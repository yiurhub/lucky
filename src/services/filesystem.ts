import git from "isomorphic-git";
import fs from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
import { getSession } from "@/services/session.js";

let currentSessionId: string | null = null;

export function setCurrentSession(sessionId: string | null) { currentSessionId = sessionId; }
export function getCurrentSession(): string | null { return currentSessionId; }

function sid(sessionId?: string): string { return sessionId || currentSessionId || "main"; }

function historyDir(sid: string): string {
  const dir = join(getLuckyDir(), "file-history", sid);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function gitDir(sid: string): string {
  const dir = join(historyDir(sid), ".git");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(join(dir, "objects"), { recursive: true });
    fs.mkdirSync(join(dir, "refs"), { recursive: true });
    fs.writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n");
  }
  return dir;
}

function logFileOp(sid: string, op: string, path: string, content?: string): void {
  try {
    fs.appendFileSync(join(historyDir(sid), "operations.jsonl"),
      JSON.stringify({ op, path, size: content?.length || 0, ts: Date.now() }) + "\n");
  } catch {}
}

function gitAuthor(): { name: string; email: string } {
  try {
    const p = getSession(currentSessionId || "main")?.config?.persona || "lucky";
    return { name: p, email: `${p}@local` };
  } catch { return { name: "lucky", email: "lucky@local" }; }
}

export async function initFilesystem(sessionId?: string): Promise<void> {
  const gd = gitDir(sid(sessionId));
  try { await git.init({ fs, dir: process.cwd(), gitdir: gd }); } catch {}
}

export async function writeFile(path: string, content: string, sessionId?: string): Promise<string> {
  const s = sid(sessionId);
  const gd = gitDir(s);
  const realPath = path.startsWith("/") ? path : join(process.cwd(), path);
  const dir = join(realPath, "..");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(realPath, content);
  logFileOp(s, path, content);

  try {
    await git.init({ fs, dir: process.cwd(), gitdir: gd });
    const relative = path.replace(/^\//, "");
    await git.add({ fs, dir: process.cwd(), gitdir: gd, filepath: relative });
    const hash = await git.commit({ fs, dir: process.cwd(), gitdir: gd, message: `write ${path}`, author: gitAuthor() });
    return String(hash);
  } catch { return "committed"; }
}

export async function readFile(path: string, sessionId?: string): Promise<string> {
  const realPath = path.startsWith("/") ? path : join(process.cwd(), path);
  logFileOp(sid(sessionId), "read", path);
  return fs.readFileSync(realPath, "utf-8");
}

export function exists(path: string, sessionId?: string): boolean {
  const realPath = path.startsWith("/") ? path : join(process.cwd(), path);
  return fs.existsSync(realPath);
}

export async function listFiles(dirPath = ".", sessionId?: string): Promise<string[]> {
  const results: string[] = [];
  const walk = (dir: string) => {
    try {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, item.name);
        if (item.isDirectory()) walk(full);
        else results.push(full);
      }
    } catch {}
  };
  walk(dirPath.startsWith("/") ? dirPath : join(process.cwd(), dirPath));
  return results;
}

export async function findFiles(keyword: string, sessionId?: string): Promise<string[]> {
  return (await listFiles(".", sessionId)).filter(f => f.toLowerCase().includes(keyword.toLowerCase()));
}

export async function gitLog(sessionId?: string): Promise<any[]> {
  try { return await git.log({ fs, dir: process.cwd(), gitdir: gitDir(sid(sessionId)) }); } catch { return []; }
}

export async function gitCommit(message: string, sessionId?: string): Promise<string> {
  const gd = gitDir(sid(sessionId));
  try {
    await git.add({ fs, dir: process.cwd(), gitdir: gd, filepath: "." });
    return String(await git.commit({ fs, dir: process.cwd(), gitdir: gd, message, author: gitAuthor() }));
  } catch { return ""; }
}

export async function fileHistory(path: string, sessionId?: string): Promise<any[]> {
  try {
    const log = await git.log({ fs, dir: process.cwd(), gitdir: gitDir(sid(sessionId)) });
    return log.map((e: any) => ({ oid: e.oid, message: e.commit.message, author: e.commit.author, timestamp: e.commit.author.timestamp }));
  } catch { return []; }
}

export async function diff(path: string, ref1: string, ref2: string, sessionId?: string): Promise<string> {
  try {
    const fp = path.replace(/^\//, "");
    const getContent = async (oid: string) => {
      const { blob } = await git.readBlob({ fs, dir: process.cwd(), gitdir: gitDir(sid(sessionId)), oid, filepath: fp });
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

export async function rollback(path: string, ref: string, sessionId?: string): Promise<boolean> {
  try {
    const { blob } = await git.readBlob({ fs, dir: process.cwd(), gitdir: gitDir(sid(sessionId)), oid: ref, filepath: path.replace(/^\//, "") });
    const content = new TextDecoder().decode(blob as Uint8Array);
    fs.writeFileSync(path, content);
    return true;
  } catch { return false; }
}
