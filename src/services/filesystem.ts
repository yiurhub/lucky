import git from "isomorphic-git";
import {createFsFromVolume, Volume} from "memfs";
import {join} from "path";
import {existsSync, mkdirSync, appendFileSync} from "fs";
import {getLuckyDir} from "@/config/index.js";
import {getSession} from "@/services/session.js";

const sessionFsInstances: Record<string, ReturnType<typeof createFsFromVolume>> = {};
let currentSessionId: string | null = null;

export function setCurrentSession(sessionId: string | null) {
  currentSessionId = sessionId;
}

export function getCurrentSession(): string | null {
  return currentSessionId;
}

function sid(sessionId?: string): string {
  return sessionId || currentSessionId || "main";
}

function historyDir(sid: string): string {
  const dir = join(getLuckyDir(), "file-history", sid);
  if (!existsSync(dir)) mkdirSync(dir, {recursive: true});
  return dir;
}

function logFileOp(sid: string, op: string, path: string, content?: string): void {
  try {
    appendFileSync(join(historyDir(sid), "operations.jsonl"), JSON.stringify({
      op,
      path,
      size: content?.length || 0,
      ts: Date.now()
    }) + "\n");
  } catch {
  }
}

function gitAuthor(): { name: string; email: string } {
  try {
    const p = getSession(currentSessionId || "main")?.config?.persona || "lucky";
    return {name: p, email: `${p}@local`};
  } catch {
    return {name: "lucky", email: "lucky@local"};
  }
}

export function getMemFs(sessionId?: string) {
  const s = sid(sessionId);
  if (!sessionFsInstances[s]) {
    const vol = new Volume();
    sessionFsInstances[s] = createFsFromVolume(vol);
    sessionFsInstances[s].mkdirSync(`/${s}`, {recursive: true});
  }
  return sessionFsInstances[s];
}

export function getSessionRoot(sessionId?: string): string {
  return `/${sid(sessionId)}`;
}

export async function initFilesystem(sessionId?: string): Promise<void> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  if (!fs.existsSync(wsRoot)) fs.mkdirSync(wsRoot, {recursive: true});
  try {
    await git.init({fs: fs as any, dir: wsRoot, gitdir: historyDir(sid(sessionId))});
  } catch {
  }
}

export async function writeFile(path: string, content: string, sessionId?: string): Promise<string> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  const s = sid(sessionId);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const fullPath = normalizedPath.startsWith(wsRoot) ? normalizedPath : `${wsRoot}${normalizedPath}`;
  const d = fullPath.substring(0, fullPath.lastIndexOf("/"));
  if (!fs.existsSync(d)) fs.mkdirSync(d, {recursive: true});
  fs.writeFileSync(fullPath, content);
  logFileOp(s, "write", path, content);
  try {
    await git.init({fs: fs as any, dir: wsRoot, gitdir: historyDir(s)});
    const relative = fullPath.replace(wsRoot, "");
    await git.add({fs: fs as any, dir: wsRoot, gitdir: historyDir(s), filepath: relative});
    const hash = await git.commit({
      fs: fs as any,
      dir: wsRoot,
      gitdir: historyDir(s),
      message: `write ${path}`,
      author: gitAuthor()
    });
    return String(hash);
  } catch {
    return "committed";
  }
}

export async function readFile(path: string, sessionId?: string): Promise<string> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const fullPath = normalizedPath.startsWith(wsRoot) ? normalizedPath : `${wsRoot}${normalizedPath}`;
  logFileOp(sid(sessionId), "read", path);
  return fs.readFileSync(fullPath, "utf-8") as string;
}

export function exists(path: string, sessionId?: string): boolean {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return fs.existsSync(normalizedPath.startsWith(wsRoot) ? normalizedPath : `${wsRoot}${normalizedPath}`);
}

export async function listFiles(dirPath = "/", sessionId?: string): Promise<string[]> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  const target = dirPath === "/" ? wsRoot : `${wsRoot}${dirPath.startsWith("/") ? dirPath : `/${dirPath}`}`;
  const results: string[] = [];
  const walk = (dir: string) => {
    try {
      for (const item of fs.readdirSync(dir, {withFileTypes: true}) as any[]) {
        if (item.isDirectory()) walk(`${dir}/${item.name}`);
        else results.push(`${dir}/${item.name}`.replace(wsRoot, ""));
      }
    } catch {
    }
  };
  walk(target);
  return results;
}

export async function findFiles(keyword: string, sessionId?: string): Promise<string[]> {
  return (await listFiles("/", sessionId)).filter(f => f.toLowerCase().includes(keyword.toLowerCase()));
}

export async function gitLog(sessionId?: string): Promise<any[]> {
  const s = sid(sessionId);
  try {
    return await git.log({fs: getMemFs(sessionId) as any, dir: getSessionRoot(sessionId), gitdir: historyDir(s)});
  } catch {
    return [];
  }
}

export async function gitCommit(message: string, sessionId?: string): Promise<string> {
  const s = sid(sessionId);
  try {
    await git.add({
      fs: getMemFs(sessionId) as any,
      dir: getSessionRoot(sessionId),
      gitdir: historyDir(s),
      filepath: "."
    });
    return String(await git.commit({
      fs: getMemFs(sessionId) as any,
      dir: getSessionRoot(sessionId),
      gitdir: historyDir(s),
      message,
      author: gitAuthor()
    }));
  } catch {
    return "";
  }
}

export async function fileHistory(path: string, sessionId?: string): Promise<any[]> {
  const s = sid(sessionId);
  try {
    const log = await git.log({fs: getMemFs(sessionId) as any, dir: getSessionRoot(sessionId), gitdir: historyDir(s)});
    return log.map((e: any) => ({
      oid: e.oid,
      message: e.commit.message,
      author: e.commit.author,
      timestamp: e.commit.author.timestamp
    }));
  } catch {
    return [];
  }
}

export async function diff(path: string, ref1: string, ref2: string, sessionId?: string): Promise<string> {
  const h = await fileHistory(path, sessionId);
  return `Git history for ${path}:\n${h.map((e: any) => `  ${String(e.oid).substring(0, 7)} - ${e.message}`).join("\n")}`;
}

export async function rollback(path: string, ref: string, sessionId?: string): Promise<boolean> {
  const s = sid(sessionId);
  try {
    const {blob} = await git.readBlob({
      fs: getMemFs(sessionId) as any,
      dir: getSessionRoot(sessionId),
      gitdir: historyDir(s),
      oid: ref,
      filepath: path
    });
    const content = new TextDecoder().decode(blob as Uint8Array);
    getMemFs(sessionId).writeFileSync(path.startsWith("/") ? path : `/${path}`, content);
    return true;
  } catch {
    return false;
  }
}

export function destroySessionFs(sessionId: string): void {
  delete sessionFsInstances[sessionId];
}
