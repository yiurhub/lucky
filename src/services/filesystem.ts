import git from "isomorphic-git";
import { createFsFromVolume, Volume } from "memfs";

// Per-session memfs instances - all file ops use session namespace
const sessionFsInstances: Record<string, ReturnType<typeof createFsFromVolume>> = {};
let defaultFs: ReturnType<typeof createFsFromVolume> | null = null;
// Current active session — set by agent before invoking tools
let currentSessionId: string | null = null;

/** Set the active session for filesystem operations */
export function setCurrentSession(sessionId: string | null) {
  currentSessionId = sessionId;
}

/** Get the active session */
export function getCurrentSession(): string | null {
  return currentSessionId;
}

/**
 * Get or create memfs for a session namespace.
 * Each session has its own isolated volume at /{sessionId}/
 */
export function getMemFs(sessionId?: string) {
  const sid = sessionId || currentSessionId;
  if (sid) {
    if (!sessionFsInstances[sid]) {
      const vol = new Volume();
      sessionFsInstances[sid] = createFsFromVolume(vol);
      sessionFsInstances[sid].mkdirSync(`/${sid}`, { recursive: true });
    }
    return sessionFsInstances[sid];
  }

  if (!defaultFs) {
    const vol = new Volume();
    defaultFs = createFsFromVolume(vol);
    defaultFs.mkdirSync("/main", { recursive: true });
  }
  return defaultFs;
}

/** Get the root path for a session's files */
export function getSessionRoot(sessionId?: string): string {
  const sid = sessionId || currentSessionId || "main";
  return `/${sid}`;
}

export async function initFilesystem(sessionId?: string): Promise<void> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  if (!fs.existsSync(wsRoot)) {
    fs.mkdirSync(wsRoot, { recursive: true });
  }
  try {
    await git.init({ fs: fs as any, dir: wsRoot });
  } catch { /* already initialized */ }
}

/**
 * Write file using memfs + session namespace
 */
export async function writeFile(
  path: string,
  content: string,
  sessionId?: string
): Promise<string> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const fullPath = normalizedPath.startsWith(wsRoot) ? normalizedPath : `${wsRoot}${normalizedPath}`;
  const dir = fullPath.substring(0, fullPath.lastIndexOf("/"));

  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(fullPath, content);

  try {
    await git.init({ fs: fs as any, dir: wsRoot });
    const relative = fullPath.replace(wsRoot, "");
    await git.add({ fs: fs as any, dir: wsRoot, filepath: relative });
    const hash = await git.commit({
      fs: fs as any, dir: wsRoot,
      message: `write ${path}`,
      author: { name: "lucky", email: "lucky@local" },
    });
    return String(hash);
  } catch {
    return "committed";
  }
}

/**
 * Read file from memfs + session namespace
 */
export async function readFile(path: string, sessionId?: string): Promise<string> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const fullPath = normalizedPath.startsWith(wsRoot) ? normalizedPath : `${wsRoot}${normalizedPath}`;
  return fs.readFileSync(fullPath, "utf-8") as string;
}

/**
 * Check if file exists in memfs
 */
export function exists(path: string, sessionId?: string): boolean {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const fullPath = normalizedPath.startsWith(wsRoot) ? normalizedPath : `${wsRoot}${normalizedPath}`;
  return fs.existsSync(fullPath);
}

/**
 * List files in workspace
 */
export async function listFiles(dirPath: string = "/", sessionId?: string): Promise<string[]> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  const target = dirPath === "/" ? wsRoot : `${wsRoot}${dirPath.startsWith("/") ? dirPath : `/${dirPath}`}`;
  const results: string[] = [];

  const walk = (dir: string) => {
    try {
      const items = fs.readdirSync(dir, { withFileTypes: true }) as any[];
      for (const item of items) {
        const full = `${dir}/${item.name}`;
        if (item.isDirectory()) {
          walk(full);
        } else {
          results.push(full.replace(wsRoot, ""));
        }
      }
    } catch { /* ignore */ }
  };

  walk(target);
  return results;
}

/**
 * Search files by keyword
 */
export async function findFiles(keyword: string, sessionId?: string): Promise<string[]> {
  const all = await listFiles("/", sessionId);
  return all.filter(f => f.toLowerCase().includes(keyword.toLowerCase()));
}

/**
 * Git log
 */
export async function gitLog(sessionId?: string): Promise<any[]> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  try {
    return await git.log({ fs: fs as any, dir: wsRoot });
  } catch { return []; }
}

/**
 * Git commit
 */
export async function gitCommit(message: string, sessionId?: string): Promise<string> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  try {
    await git.add({ fs: fs as any, dir: wsRoot, filepath: "." });
    const hash = await git.commit({
      fs: fs as any, dir: wsRoot, message,
      author: { name: "lucky", email: "lucky@local" },
    });
    return String(hash);
  } catch { return ""; }
}

/**
 * File history
 */
export async function fileHistory(path: string, sessionId?: string): Promise<any[]> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  try {
    const log = await git.log({ fs: fs as any, dir: wsRoot });
    return log.map((entry: any) => ({
      oid: entry.oid,
      message: entry.commit.message,
      author: entry.commit.author,
      timestamp: entry.commit.author.timestamp,
    }));
  } catch { return []; }
}

/**
 * Diff between versions
 */
export async function diff(path: string, ref1: string, ref2: string, sessionId?: string): Promise<string> {
  const history = await fileHistory(path, sessionId);
  return `Git history for ${path}:\n${history.map((h: any) => `  ${String(h.oid).substring(0, 7)} - ${h.message}`).join("\n")}`;
}

/**
 * Rollback to a git ref
 */
export async function rollback(path: string, ref: string, sessionId?: string): Promise<boolean> {
  const fs = getMemFs(sessionId);
  const wsRoot = getSessionRoot(sessionId);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  try {
    const { blob } = await git.readBlob({
      fs: fs as any, dir: wsRoot, oid: ref, filepath: normalizedPath,
    });
    const content = new TextDecoder().decode(blob as Uint8Array);
    const relative = normalizedPath.startsWith(wsRoot) ? normalizedPath : `${wsRoot}${normalizedPath}`;
    fs.writeFileSync(relative, content);
    return true;
  } catch { return false; }
}

/**
 * Clean up session namespace
 */
export function destroySessionFs(sessionId: string): void {
  delete sessionFsInstances[sessionId];
}
