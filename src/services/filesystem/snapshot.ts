/** Per-file full-content snapshots under
 *  `~/.lucky/file-history/<sessionId>/<pathHash>/<contentHash>@v<n>`. Not a
 *  VCS — each write saves a complete copy; rollback reads a snapshot, diff
 *  compares two. Version numbers are monotonic so pruning never renumbers
 *  later copies. */
import { mkdir, writeFile as nodeWriteFile, readdir, stat, unlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { getLuckyDir } from "@/config/index.js";

async function pathExists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

/** Full 40-char sha1 hex — truncated hashes as directory/snapshot names collide and merge unrelated histories. */
function hash(s: string): string {
  return createHash("sha1").update(s, "utf-8").digest("hex");
}

async function historyDir(sessionId: string): Promise<string> {
  const dir = join(getLuckyDir(), "file-history", sessionId);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function snapshotDir(sessionId: string, absPath: string): Promise<string> {
  return join(await historyDir(sessionId), hash(absPath));
}

const VERSION_RE = /@v(\d+)$/;

/** Per-file FIFO cap on full-content snapshots. lucky's history is per-file
 *  (each write stores one @v<n>), unlike Claude Code's per-turn snapshot model,
 *  so a per-file bound is what keeps a hot file's versions from growing without
 *  limit. Compaction-independent: rollback always retains a recent window. */
const MAX_VERSIONS_PER_FILE = 100;

async function saveSnapshot(sessionId: string, absPath: string, content: string): Promise<{ hash: string; version: number }> {
  const dir = await snapshotDir(sessionId, absPath);
  await mkdir(dir, { recursive: true });
  const marker = join(dir, ".path");
  if (!(await pathExists(marker))) await nodeWriteFile(marker, absPath);
  // Version = highest existing + 1, NOT file-count + 1: pruning drops old
  // `@v<n>`, and a count-based scheme would then reuse a number and overwrite a
  // newer snapshot. Monotonic numbering survives pruning.
  const entries = await readdir(dir);
  const maxV = entries.reduce((mx, f) => {
    const m = f.match(VERSION_RE);
    return m ? Math.max(mx, parseInt(m[1], 10)) : mx;
  }, 0);
  const version = maxV + 1;
  const contentHash = hash(content);
  await nodeWriteFile(join(dir, `${contentHash}@v${version}`), content);
  await pruneOldestSnapshots(dir, MAX_VERSIONS_PER_FILE);
  return { hash: contentHash, version };
}

/** Delete the lowest-versioned snapshots until at most `keep` remain. Version
 *  numbers are monotonic, so this never renumbers later copies. */
async function pruneOldestSnapshots(dir: string, keep: number): Promise<void> {
  const entries = (await readdir(dir))
    .map((f) => {
      const m = f.match(VERSION_RE);
      return m ? { file: f, version: parseInt(m[1], 10) } : null;
    })
    .filter((v): v is { file: string; version: number } => v !== null);
  if (entries.length <= keep) return;
  entries.sort((a, b) => a.version - b.version);
  for (const { file } of entries.slice(0, entries.length - keep)) {
    try { await unlink(join(dir, file)); } catch {}
  }
}

async function snapshotFile(sessionId: string, absPath: string, ref: string): Promise<string | null> {
  const dir = await snapshotDir(sessionId, absPath);
  if (!(await pathExists(dir))) return null;
  const v = String(ref).replace(/^.*@v/, "").replace(/^v/, "");
  const entries = await readdir(dir);
  const found = entries.find((f) => VERSION_RE.test(f) && f.endsWith(`@v${v}`));
  return found ? join(dir, found) : null;
}

/** Highest existing @v<n> in a file's version dir, or null when the file was
 *  never written. message-history.beginTurn records this per tracked file so a
 *  rewind can resolve the version recorded at each message. */
async function latestVersion(sessionId: string, absPath: string): Promise<number | null> {
  const dir = await snapshotDir(sessionId, absPath);
  if (!(await pathExists(dir))) return null;
  let maxV: number | null = null;
  for (const f of await readdir(dir)) {
    const m = f.match(VERSION_RE);
    if (m) maxV = Math.max(maxV ?? 0, parseInt(m[1], 10));
  }
  return maxV;
}

/** Remove the entire file-history tree for a session — per-file snapshot dirs
 *  plus the session-owned blob store beneath `__blobs__`. Called on session
 *  deletion so neither orphans. No-op when the session never wrote anything. */
export async function removeSessionFileHistory(sessionId: string): Promise<void> {
  const dir = join(getLuckyDir(), "file-history", sessionId);
  try { await rm(dir, { recursive: true, force: true }); } catch {}
}

/** Internal accessors used by io.ts and message-history.ts (so they don't
 *  reach into fs/promises for snapshot paths themselves). */
export const __internal = {
  historyDir,
  snapshotDir,
  saveSnapshot,
  snapshotFile,
  latestVersion,
  pathExists,
  VERSION_RE,
};