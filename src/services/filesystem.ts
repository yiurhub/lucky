import git from "isomorphic-git";
import fs from "fs";
import { resolve, join, relative } from "path";
import { createTwoFilesPatch } from "diff";
import { getLuckyDir } from "@/config/index.js";
import { getSession } from "@/services/session.js";

// --- read options ---
export interface ReadOptions {
  start?: number;     // byte offset start
  end?: number;       // byte offset end (exclusive)
  startLine?: number; // line index (0-based)
  lines?: number;     // max lines (with startLine)
}
export interface ReadLinesResult { lines: string[]; hasMore: boolean; totalLines: number }

// --- write options ---
export interface WriteOptions {
  offset?: number;   // byte offset to write at
  append?: boolean;  // append to end
  noGit?: boolean;   // skip git commit
}

// --- internal helpers ---
function historyDir(sessionId: string): string {
  const dir = join(getLuckyDir(), "file-history", sessionId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function gitDir(sessionId: string): string {
  const dir = join(historyDir(sessionId), ".git");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(join(dir, "objects"), { recursive: true });
    fs.mkdirSync(join(dir, "refs"), { recursive: true });
    fs.writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n");
  }
  return dir;
}
function logFileOp(sessionId: string, op: string, path: string, content?: string): void {
  try {
    fs.appendFileSync(join(historyDir(sessionId), "operations.jsonl"),
      JSON.stringify({ op, path, size: content?.length || 0, ts: Date.now() }) + "\n");
  } catch {}
}
function gitAuthor(sessionId: string): { name: string; email: string } {
  try { const p = getSession(sessionId)?.config?.persona || "lucky"; return { name: p, email: `${p}@local` }; }
  catch { return { name: "lucky", email: "lucky@local" }; }
}
// --- exports ---

export async function initFilesystem(sessionId: string): Promise<void> {
  const gd = gitDir(sessionId);
  try { await git.init({ fs, dir: process.cwd(), gitdir: gd }); } catch {}
}

/** Read file: full, byte-range, or line-range. */
export function readFile(path: string, sessionId: string, opts?: ReadOptions): string | ReadLinesResult {
  const rp = resolve(path);
  // line mode
  if (opts?.startLine !== undefined) {
    const all = fs.readFileSync(rp, "utf-8").split("\n");
    const end = opts.lines ? opts.startLine + opts.lines : all.length;
    logFileOp(sessionId, "read_lines", `${path} L${opts.startLine}-${end}`);
    return { lines: all.slice(opts.startLine, end), hasMore: end < all.length, totalLines: all.length };
  }
  // byte-range mode
  if (opts?.start !== undefined && opts?.end !== undefined) {
    const len = opts.end - opts.start;
    if (len <= 0) return "";
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(rp, "r");
    try { fs.readSync(fd, buf, 0, len, opts.start); } finally { fs.closeSync(fd); }
    logFileOp(sessionId, "read_segment", `${path} [${opts.start}:${opts.end}]`);
    return buf.toString("utf-8");
  }
  // full read
  logFileOp(sessionId, "read", path);
  return fs.readFileSync(rp, "utf-8");
}

/** Write/overwrite file. Supports offset for partial writes. No-op for null content. */
export async function writeFile(path: string, content: string, sessionId: string, opts?: WriteOptions): Promise<string> {
  const rp = resolve(path);
  const dirP = join(rp, "..");
  if (!fs.existsSync(dirP)) fs.mkdirSync(dirP, { recursive: true });

  if (opts?.offset !== undefined) {
    const fd = fs.openSync(rp, "r+");
    try { fs.writeSync(fd, content, opts.offset, "utf-8"); } finally { fs.closeSync(fd); }
    logFileOp(sessionId, "write_segment", `${path} @${opts.offset}`);
    return "written";
  }
  if (opts?.append) {
    fs.appendFileSync(rp, content, "utf-8");
    logFileOp(sessionId, "write_append", path, content);
    return "appended";
  }

  // Full overwrite
  const oldContent = fs.existsSync(rp) ? fs.readFileSync(rp, "utf-8") : "";
  fs.writeFileSync(rp, content);
  logFileOp(sessionId, "write", path, content);

  const relPath = relative(process.cwd(), rp).replace(/\\/g, "/");
  const patch = createTwoFilesPatch(`a/${relPath}`, `b/${relPath}`, oldContent, content);
  const diffText = `diff --git a/${relPath} b/${relPath}\n${patch}`;
  if (opts?.noGit) return diffText;

  const gd = gitDir(sessionId);
  try {
    await git.init({ fs, dir: process.cwd(), gitdir: gd });
    await git.add({ fs, dir: process.cwd(), gitdir: gd, filepath: relPath });
    await git.commit({ fs, dir: process.cwd(), gitdir: gd, message: `write ${path}`, author: gitAuthor(sessionId) });
    return diffText;
  } catch { return diffText; }
}

export function exists(path: string): boolean { return fs.existsSync(resolve(path)); }

export function getFileSize(path: string): number {
  try { return fs.statSync(resolve(path)).size; } catch { return -1; }
}

export async function listFiles(dirPath: string): Promise<string[]> {
  const results: string[] = [];
  const walk = (dir: string) => {
    try { for (const item of fs.readdirSync(dir, { withFileTypes: true })) { const full = join(dir, item.name); item.isDirectory() ? walk(full) : results.push(full); } } catch {}
  };
  walk(resolve(dirPath));
  return results;
}

export async function findFiles(keyword: string): Promise<string[]> {
  return (await listFiles(".")).filter(f => f.toLowerCase().includes(keyword.toLowerCase()));
}

export async function gitLog(sessionId: string): Promise<any[]> {
  try { return await git.log({ fs, dir: process.cwd(), gitdir: gitDir(sessionId) }); } catch { return []; }
}

export async function gitCommit(message: string, sessionId: string): Promise<string> {
  const gd = gitDir(sessionId);
  try {
    await git.add({ fs, dir: process.cwd(), gitdir: gd, filepath: "." });
    return String(await git.commit({ fs, dir: process.cwd(), gitdir: gd, message, author: gitAuthor(sessionId) }));
  } catch { return ""; }
}

export async function fileHistory(sessionId: string): Promise<any[]> {
  try {
    const log = await git.log({ fs, dir: process.cwd(), gitdir: gitDir(sessionId) });
    return log.map((e: any) => ({ oid: e.oid, message: e.commit.message, author: e.commit.author, timestamp: e.commit.author.timestamp }));
  } catch { return []; }
}

export async function diff(path: string, ref1: string, ref2: string, sessionId: string): Promise<string> {
  try {
    const fp = path.replace(/^\//, "");
    const getContent = async (oid: string) => {
      const { blob } = await git.readBlob({ fs, dir: process.cwd(), gitdir: gitDir(sessionId), oid, filepath: fp });
      return new TextDecoder().decode(blob as Uint8Array);
    };
    const oldC = (await getContent(ref1)).split("\n");
    const newC = (await getContent(ref2)).split("\n");
    const out: string[] = [];
    for (let i = 0; i < Math.max(oldC.length, newC.length); i++) {
      if (oldC[i] === newC[i]) continue;
      if (i < oldC.length) out.push(`- ${oldC[i]}`);
      if (i < newC.length) out.push(`+ ${newC[i]}`);
    }
    return out.join("\n") || "(no changes)";
  } catch (e: any) { return `diff error: ${e.message}`; }
}

export async function rollback(path: string, ref: string, sessionId: string): Promise<boolean> {
  try {
    const { blob } = await git.readBlob({ fs, dir: process.cwd(), gitdir: gitDir(sessionId), oid: ref, filepath: path.replace(/^\//, "") });
    fs.writeFileSync(path, new TextDecoder().decode(blob as Uint8Array));
    return true;
  } catch { return false; }
}
