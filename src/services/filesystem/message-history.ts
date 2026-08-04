/** Per-message snapshot layer over the per-file version store (snapshot.ts).
 *  CC `fileHistory` parity: one snapshot per user message records every tracked
 *  file's backup version, so a rewind can restore the tree to the state before
 *  a message. snapshots.json holds the message→version map; the versioned
 *  content lives in snapshot.ts's per-file dirs. */
import { readFile as nodeReadFile, unlink, mkdir, writeFile as nodeWriteFile, stat, chmod } from "node:fs/promises";
import { join } from "node:path";
import { diffLines } from "diff";
import { loadConfig, getLuckyDir } from "@/config/index.js";
import { logFileOp } from "@/services/session/operations-logger.js";
import { __internal } from "./snapshot.js";

/** CC `MAX_SNAPSHOTS` parity — keep the last 100 per-message snapshots. */
const MAX_SNAPSHOTS = 100;

/** Per-session id of the message currently being processed. Set by beginTurn,
 *  consumed by track (to attach the pre-write backup to this message). */
const currentMessage = new Map<string, string>();

interface SnapshotRecord {
  messageId: string;
  timestamp: number;
  files: Record<string, number | null>;
}

export interface MessageSnapshot {
  messageId: string;
  timestamp: number;
  filesChanged: number;
  insertions: number;
  deletions: number;
}

function isEnvTruthy(v: string | undefined): boolean {
  return v !== undefined && !["", "0", "false", "no", "off"].includes(v.trim().toLowerCase());
}

/** CC `fileCheckpointingEnabled` parity — on unless config disables it or
 *  LUCKY_DISABLE_FILE_CHECKPOINTING is set. Only gates the per-message layer;
 *  the per-file version store (rollback/history/diff) keeps recording. */
export function isEnabled(): boolean {
  return (loadConfig().fileCheckpointingEnabled ?? true) !== false && !isEnvTruthy(process.env.LUCKY_DISABLE_FILE_CHECKPOINTING);
}

async function snapshotsFile(sessionId: string): Promise<string> {
  return join(getLuckyDir(), "file-history", sessionId, "snapshots.json");
}

async function loadSnapshots(sessionId: string): Promise<SnapshotRecord[]> {
  try {
    return JSON.parse(await nodeReadFile(await snapshotsFile(sessionId), "utf-8")) as SnapshotRecord[];
  } catch { return []; }
}

async function saveSnapshots(sessionId: string, snaps: SnapshotRecord[]): Promise<void> {
  const f = await snapshotsFile(sessionId);
  await mkdir(join(f, ".."), { recursive: true });
  await nodeWriteFile(f, JSON.stringify(snaps));
}

/** Turn-start capture: record every already-tracked file's current backup
 *  version into a new snapshot for `messageId` (null when the file has no
 *  versions yet — e.g. it was created but never re-written, so a rewind
 *  deletes it). Keeps the last MAX_SNAPSHOTS. Best-effort, never throws. */
export async function beginTurn(sessionId: string, messageId: string): Promise<void> {
  if (!isEnabled()) return;
  try {
    const snaps = await loadSnapshots(sessionId);
    const tracked = new Set<string>();
    for (const s of snaps) for (const p of Object.keys(s.files)) tracked.add(p);
    const files: Record<string, number | null> = {};
    await Promise.all([...tracked].map(async (p) => { files[p] = await __internal.latestVersion(sessionId, p); }));
    snaps.push({ messageId, timestamp: Date.now(), files });
    if (snaps.length > MAX_SNAPSHOTS) snaps.splice(0, snaps.length - MAX_SNAPSHOTS);
    await saveSnapshots(sessionId, snaps);
    currentMessage.set(sessionId, messageId);
  } catch { /* best-effort — a snapshot failure never breaks a turn */ }
}

/** Attach `version` (or null) to the current message's snapshot record for
 *  `absPath`. No-op when there is no current message (e.g. CLI write outside a
 *  turn) or the recorded message is no longer the last snapshot. */
async function setRecord(sessionId: string, absPath: string, version: number | null): Promise<void> {
  const msgId = currentMessage.get(sessionId);
  if (msgId === undefined) return;
  try {
    const snaps = await loadSnapshots(sessionId);
    const cur = snaps[snaps.length - 1];
    if (cur && cur.messageId === msgId) {
      cur.files[absPath] = version;
      await saveSnapshots(sessionId, snaps);
    }
  } catch {}
}

/** Pre-write backup (CC `trackEdit` parity). When the file exists, `preContent`
 *  becomes a new version — that is the backup restored by a rewind to the
 *  current message. When it does not exist, the record becomes null (rewind
 *  deletes the created file). With no current message the backup is still saved,
 *  preserving the per-file history that rollback/history/diff read. Best-effort. */
export async function track(
  sessionId: string,
  absPath: string,
  existed: boolean,
  preContent: string,
): Promise<{ version: number; hash: string } | null> {
  if (!existed) {
    await setRecord(sessionId, absPath, null);
    return null;
  }
  const saved = await __internal.saveSnapshot(sessionId, absPath, preContent);
  await setRecord(sessionId, absPath, saved.version);
  return saved;
}

/** Content of a recorded version for `absPath` (null when the version is null
 *  or its backup was pruned). */
async function versionContent(sessionId: string, absPath: string, version: number | null): Promise<string | null> {
  if (version === null) return null;
  const f = await __internal.snapshotFile(sessionId, absPath, String(version));
  if (!f) return null;
  try { return await nodeReadFile(f, "utf-8"); } catch { return null; }
}

function diffStats(a: string | null, b: string | null): { insertions: number; deletions: number } {
  let insertions = 0;
  let deletions = 0;
  for (const p of diffLines(a ?? "", b ?? "")) {
    if (p.added) insertions += p.count ?? 0;
    else if (p.removed) deletions += p.count ?? 0;
  }
  return { insertions, deletions };
}

/** Per-message snapshot summary. Each row's filesChanged/insertions/deletions
 *  are the changes between that message's recorded state and the latest one —
 *  i.e. what a rewind to that message would apply. */
export async function list(sessionId: string): Promise<MessageSnapshot[]> {
  const snaps = await loadSnapshots(sessionId);
  if (snaps.length === 0) return [];
  const latest = snaps[snaps.length - 1];
  const out: MessageSnapshot[] = [];
  for (const s of snaps) {
    let filesChanged = 0;
    let insertions = 0;
    let deletions = 0;
    const paths = new Set([...Object.keys(s.files), ...Object.keys(latest.files)]);
    for (const p of paths) {
      const vs = s.files[p] ?? null;
      const vl = latest.files[p] ?? null;
      if (vs === vl) continue; // same recorded version → identical state
      const a = await versionContent(sessionId, p, vs);
      const b = await versionContent(sessionId, p, vl);
      if (a === b) continue; // version advanced but content unchanged
      filesChanged++;
      const d = diffStats(a, b);
      insertions += d.insertions;
      deletions += d.deletions;
    }
    out.push({ messageId: s.messageId, timestamp: s.timestamp, filesChanged, insertions, deletions });
  }
  return out;
}

/** Restore every tracked file to the version recorded at `messageId` (null →
 *  unlink the real file). Writes only when the real content differs from the
 *  backup, mirroring CC `checkOriginFileChanged`; the restored file inherits the
 *  backup's exec bits when present (CC chmod parity). Best-effort per file;
 *  returns the list of files actually changed. */
export async function rewind(sessionId: string, messageId: string): Promise<{ changed: string[]; found: boolean }> {
  const snaps = await loadSnapshots(sessionId);
  const target = snaps.find((s) => s.messageId === messageId);
  if (!target) return { changed: [], found: false };
  const changed: string[] = [];
  for (const [absPath, version] of Object.entries(target.files)) {
    try {
      if (version === null) {
        if (await __internal.pathExists(absPath)) {
          await unlink(absPath);
          changed.push(absPath);
          logFileOp(sessionId, "rewind_delete", absPath);
        }
        continue;
      }
      const backup = await __internal.snapshotFile(sessionId, absPath, String(version));
      if (!backup) continue; // version pruned — nothing to restore
      const backupContent = await nodeReadFile(backup, "utf-8");
      const realContent = (await __internal.pathExists(absPath))
        ? await nodeReadFile(absPath, "utf-8").catch(() => null)
        : null;
      if (realContent === backupContent) continue; // already at the recorded state
      await mkdir(join(absPath, ".."), { recursive: true });
      await nodeWriteFile(absPath, backupContent);
      const st = await stat(backup).catch(() => null);
      if (st && (st.mode & 0o111) !== 0) await chmod(absPath, st.mode & 0o777).catch(() => {});
      changed.push(absPath);
      logFileOp(sessionId, "rewind", absPath);
    } catch { /* best-effort per file */ }
  }
  return { changed, found: true };
}
