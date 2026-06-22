import fs from "fs";
import { resolve, join, relative } from "path";
import { createHash } from "crypto";
import { createTwoFilesPatch } from "diff";
import { getLuckyDir } from "@/config/index.js";

// File version history — full-content snapshots, no VCS.
//
// Each write saves a full snapshot of the resulting file content under
// ~/.lucky/file-history/<sessionId>/<pathHash>/<contentHash>@v<n>, where
// <pathHash> is a stable hash of the absolute path (so a path maps to one
// directory regardless of separators) and <n> is a per-path, monotonically
// increasing version number. A ".path" marker in each directory stores the
// original path so history listings can display it. rollback reads a
// snapshot directly; diff compares two snapshots.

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
  noGit?: boolean;   // skip the version snapshot
}

// --- internal helpers ---

// Per-session history root: ~/.lucky/file-history/<sessionId>/
function historyDir(sessionId: string): string {
  const dir = join(getLuckyDir(), "file-history", sessionId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function logFileOp(sessionId: string, op: string, path: string, content?: string): void {
  try {
    fs.appendFileSync(join(historyDir(sessionId), "operations.jsonl"),
      JSON.stringify({ op, path, size: content?.length || 0, ts: Date.now() }) + "\n");
  } catch {}
}

// Stable hash (full sha1 hex, 40 chars) for content or paths. Never truncated
// — a truncated hash used as a directory/snapshot name collides and would mix
// up or overwrite unrelated file histories.
function hash(s: string): string {
  return createHash("sha1").update(s, "utf-8").digest("hex");
}

// Directory holding all snapshots of one file path: historyDir/<pathHash>/
function snapshotDir(sessionId: string, absPath: string): string {
  return join(historyDir(sessionId), hash(absPath));
}

const VERSION_RE = /@v(\d+)$/;

// Persist a full-content snapshot for the current write. Creates a new file
// named <contentHash>@v<n>; n is per-path and monotonically increasing.
function saveSnapshot(sessionId: string, absPath: string, content: string): { hash: string; version: number } {
  const dir = snapshotDir(sessionId, absPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const marker = join(dir, ".path");
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, absPath);
  const version = fs.readdirSync(dir).filter((f) => VERSION_RE.test(f)).length + 1;
  const contentHash = hash(content);
  fs.writeFileSync(join(dir, `${contentHash}@v${version}`), content);
  return { hash: contentHash, version };
}

// Resolve the snapshot file for a path + version label. Accepts "2", "v2",
// or "<hash>@v2".
function snapshotFile(sessionId: string, absPath: string, ref: string): string | null {
  const dir = snapshotDir(sessionId, absPath);
  if (!fs.existsSync(dir)) return null;
  const v = String(ref).replace(/^.*@v/, "").replace(/^v/, "");
  const found = fs.readdirSync(dir).find((f) => VERSION_RE.test(f) && f.endsWith(`@v${v}`));
  return found ? join(dir, found) : null;
}

// --- exports ---

export async function initFilesystem(sessionId: string): Promise<void> {
  historyDir(sessionId);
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

/** Write content, then save a full-content snapshot for version history
 *  (unless opts.noGit). Returns a unified diff of old → new for display. */
export async function writeFile(path: string, content: string, sessionId: string, opts?: WriteOptions): Promise<string> {
  const rp = resolve(path);
  const dirP = join(rp, "..");
  if (!fs.existsSync(dirP)) fs.mkdirSync(dirP, { recursive: true });

  const oldContent = fs.existsSync(rp) ? fs.readFileSync(rp, "utf-8") : "";
  let finalContent: string;

  if (opts?.offset !== undefined) {
    const fd = fs.openSync(rp, "r+");
    try { fs.writeSync(fd, content, opts.offset, "utf-8"); } finally { fs.closeSync(fd); }
    finalContent = fs.readFileSync(rp, "utf-8");
    logFileOp(sessionId, "write_segment", `${path} @${opts.offset}`);
  } else if (opts?.append) {
    fs.appendFileSync(rp, content, "utf-8");
    finalContent = fs.readFileSync(rp, "utf-8");
    logFileOp(sessionId, "write_append", path, content);
  } else {
    fs.writeFileSync(rp, content);
    finalContent = content;
    logFileOp(sessionId, "write", path, content);
  }

  if (!opts?.noGit) saveSnapshot(sessionId, rp, finalContent);

  const relPath = relative(process.cwd(), rp).replace(/\\/g, "/");
  const patch = createTwoFilesPatch(`a/${relPath}`, `b/${relPath}`, oldContent, finalContent);
  return `diff --git a/${relPath} b/${relPath}\n${patch}`;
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

/** List every saved snapshot version across all files in a session. */
export async function fileHistory(sessionId: string): Promise<Array<{ path: string; hash: string; version: string; timestamp: number }>> {
  const root = historyDir(sessionId);
  if (!fs.existsSync(root)) return [];
  const out: Array<{ path: string; hash: string; version: string; timestamp: number }> = [];
  for (const sub of fs.readdirSync(root, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    const dir = join(root, sub.name);
    const marker = join(dir, ".path");
    const pathStr = fs.existsSync(marker) ? fs.readFileSync(marker, "utf-8") : sub.name;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(VERSION_RE);
      if (!m || m.index === undefined) continue;
      let ts = 0;
      try { ts = fs.statSync(join(dir, f)).mtimeMs; } catch {}
      out.push({ path: pathStr, hash: f.slice(0, m.index), version: m[1], timestamp: ts });
    }
  }
  out.sort((a, b) => a.timestamp - b.timestamp);
  for (const r of out) console.log(`  v${r.version}  ${r.hash}  ${new Date(r.timestamp).toLocaleString()}  ${r.path}`);
  return out;
}

/** Show the unified diff between two versions of a file. */
export async function diff(path: string, ref1: string, ref2: string, sessionId: string): Promise<string> {
  const rp = resolve(path);
  const f1 = snapshotFile(sessionId, rp, ref1);
  const f2 = snapshotFile(sessionId, rp, ref2);
  if (!f1 || !f2) { console.log(`Version not found: ${!f1 ? ref1 : ref2}`); return ""; }
  const c1 = fs.readFileSync(f1, "utf-8");
  const c2 = fs.readFileSync(f2, "utf-8");
  const relPath = relative(process.cwd(), rp).replace(/\\/g, "/");
  const patch = createTwoFilesPatch(`a/${relPath}`, `b/${relPath}`, c1, c2);
  const out = `diff --git a/${relPath} (${ref1} → ${ref2})\n${patch}`;
  console.log(out);
  return out;
}

/** Restore a file to a previously saved version. */
export async function rollback(path: string, ref: string, sessionId: string): Promise<boolean> {
  const rp = resolve(path);
  const f = snapshotFile(sessionId, rp, ref);
  if (!f) { console.log(`Version ${ref} not found for ${path}`); return false; }
  const content = fs.readFileSync(f, "utf-8");
  const dirP = join(rp, "..");
  if (!fs.existsSync(dirP)) fs.mkdirSync(dirP, { recursive: true });
  fs.writeFileSync(rp, content);
  logFileOp(sessionId, "rollback", `${path} → ${ref}`);
  console.log(`Rolled back ${path} to ${ref}`);
  return true;
}
