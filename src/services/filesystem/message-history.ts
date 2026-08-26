/** CC fileHistory state machine (Claude-Code/src/utils/fileHistory.ts) —
 *  ported, with CC's in-memory + sessionStorage state persisted as a per-session
 *  snapshots.json (lucky is a server; there is no sessionStorage). State shape
 *  mirrors CC's FileHistoryState exactly: one snapshot per user message records
 *  every tracked file's {backupFileName, version, backupTime}; rewind restores
 *  the recorded versions (or deletes files whose recorded marker is null). */
import { readFile as nodeReadFile, unlink, mkdir, writeFile as nodeWriteFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { diffLines } from 'diff';
import { loadConfig, getLuckyDir } from '@/config/index.js';
import { logFileOp } from '@/services/session/operations-logger.js';
import {
  checkOriginFileChanged,
  createBackup,
  pathExists,
  resolveBackupPath,
  restoreBackup,
  type FileHistoryBackup,
} from './snapshot.js';

/** CC `MAX_SNAPSHOTS` parity — keep the last 100 per-message snapshots. */
const MAX_SNAPSHOTS = 100;

/** CC getOriginalCwd parity — the server's boot cwd anchors relative tracking
 *  keys (maybeShortenFilePath / maybeExpandFilePath). */
const SESSION_CWD = process.cwd();

export interface FileHistorySnapshot {
  messageId: string;
  trackedFileBackups: Record<string, FileHistoryBackup>;
  timestamp: Date;
}

export interface FileHistoryState {
  snapshots: FileHistorySnapshot[];
  trackedFiles: string[];
  /** Monotonically-increasing counter incremented on every snapshot, even when
   *  old snapshots are evicted (CC snapshotSequence parity). */
  snapshotSequence: number;
}

/** Per-message snapshot summary served to the UI (unchanged wire shape). */
export interface MessageSnapshot {
  messageId: string;
  timestamp: number;
  filesChanged: number;
  insertions: number;
  deletions: number;
}

export type DiffStats =
  | {
      filesChanged?: string[];
      insertions: number;
      deletions: number;
    }
  | undefined;

function isEnvTruthy(v: string | undefined): boolean {
  return v !== undefined && !['', '0', 'false', 'no', 'off'].includes(v.trim().toLowerCase());
}

/** CC `fileCheckpointingEnabled` parity — on unless config disables it or
 *  LUCKY_DISABLE_FILE_CHECKPOINTING is set. */
export function isEnabled(): boolean {
  return (
    (loadConfig().fileCheckpointingEnabled ?? true) !== false &&
    !isEnvTruthy(process.env.LUCKY_DISABLE_FILE_CHECKPOINTING)
  );
}

async function stateFile(sessionId: string): Promise<string> {
  return join(getLuckyDir(), 'file-history', sessionId, 'snapshots.json');
}

/** State accessor for the io.ts CLI listing (backup names → paths). */
export async function loadState(sessionId: string): Promise<FileHistoryState> {
  try {
    const raw = JSON.parse(await nodeReadFile(await stateFile(sessionId), 'utf-8')) as FileHistoryState;
    return {
      snapshots: Array.isArray(raw.snapshots) ? raw.snapshots : [],
      trackedFiles: Array.isArray(raw.trackedFiles) ? raw.trackedFiles : [],
      snapshotSequence: typeof raw.snapshotSequence === 'number' ? raw.snapshotSequence : 0,
    };
  } catch {
    return { snapshots: [], trackedFiles: [], snapshotSequence: 0 };
  }
}

async function saveState(sessionId: string, state: FileHistoryState): Promise<void> {
  const f = await stateFile(sessionId);
  await mkdir(join(f, '..'), { recursive: true });
  await nodeWriteFile(f, JSON.stringify(state));
}

/** CC maybeShortenFilePath — use the relative path as the tracking key. */
function maybeShortenFilePath(filePath: string): string {
  if (!isAbsolute(filePath)) return filePath;
  if (filePath.startsWith(SESSION_CWD)) return relative(SESSION_CWD, filePath);
  return filePath;
}

/** CC maybeExpandFilePath. */
function maybeExpandFilePath(filePath: string): string {
  if (isAbsolute(filePath)) return filePath;
  return join(SESSION_CWD, filePath);
}

function isENOENT(e: unknown): boolean {
  return (e as NodeJS.ErrnoException).code === 'ENOENT';
}

/** CC fileHistoryTrackEdit — pre-write v1 backup, retroactively tracked into
 *  the most recent snapshot (which is this message's, created by makeSnapshot
 *  at turn start). The v1 backup is deterministic per path and only created
 *  once — a second trackEdit after an edit would corrupt it with post-edit
 *  content. Best-effort, never throws. */
export async function trackEdit(sessionId: string, filePath: string): Promise<number | null> {
  if (!isEnabled()) return null;
  const trackingPath = maybeShortenFilePath(filePath);
  const state = await loadState(sessionId);
  const mostRecent = state.snapshots.at(-1);
  if (!mostRecent) return null;
  if (mostRecent.trackedFileBackups[trackingPath]) {
    return mostRecent.trackedFileBackups[trackingPath].version;
  }

  let backup: FileHistoryBackup;
  try {
    backup = await createBackup(filePath, 1, sessionId);
  } catch {
    return null;
  }

  // Re-check tracked (another trackEdit may have raced between load and here).
  const latest = state.snapshots.at(-1);
  if (!latest || latest.trackedFileBackups[trackingPath]) return null;
  const updatedTrackedFiles = state.trackedFiles.includes(trackingPath)
    ? state.trackedFiles
    : [...state.trackedFiles, trackingPath];
  const updatedMostRecentSnapshot = {
    ...latest,
    trackedFileBackups: {
      ...latest.trackedFileBackups,
      [trackingPath]: backup,
    },
  };
  const updatedState: FileHistoryState = {
    ...state,
    snapshots: (() => {
      const copy = state.snapshots.slice();
      copy[copy.length - 1] = updatedMostRecentSnapshot;
      return copy;
    })(),
    trackedFiles: updatedTrackedFiles,
  };
  await saveState(sessionId, updatedState);
  return backup.version;
}

/** CC fileHistoryMakeSnapshot — called at turn start (run.ts, with the human
 *  message id). Backs up every tracked file that changed since its latest
 *  backup (next version; ENOENT → null marker), then commits a new snapshot;
 *  the ring keeps the last MAX_SNAPSHOTS. Best-effort, never throws. */
export async function makeSnapshot(sessionId: string, messageId: string): Promise<void> {
  if (!isEnabled()) return;
  try {
    const state = await loadState(sessionId);
    const trackedFileBackups: Record<string, FileHistoryBackup> = {};
    const mostRecentSnapshot = state.snapshots.at(-1);
    if (mostRecentSnapshot) {
      await Promise.all(
        Array.from(state.trackedFiles, async (trackingPath) => {
          try {
            const filePath = maybeExpandFilePath(trackingPath);
            const latestBackup = mostRecentSnapshot.trackedFileBackups[trackingPath];
            const nextVersion = latestBackup ? latestBackup.version + 1 : 1;

            // Stat the file once; ENOENT means the tracked file was deleted.
            let fileStats: import('node:fs').Stats | undefined;
            try {
              fileStats = await stat(filePath);
            } catch (e: unknown) {
              if (!isENOENT(e)) throw e;
            }

            if (!fileStats) {
              trackedFileBackups[trackingPath] = {
                backupFileName: null,
                version: nextVersion,
                backupTime: new Date(),
              };
              return;
            }

            // File exists — reuse the latest backup when it didn't change.
            if (
              latestBackup &&
              latestBackup.backupFileName !== null &&
              !(await checkOriginFileChanged(filePath, latestBackup.backupFileName, sessionId, fileStats))
            ) {
              trackedFileBackups[trackingPath] = latestBackup;
              return;
            }

            // File is newer than the latest backup — create a new version.
            trackedFileBackups[trackingPath] = await createBackup(filePath, nextVersion, sessionId);
          } catch {
            /* best-effort per file */
          }
        })
      );
    }

    // Read state.trackedFiles FRESH — if trackEdit added a file during the
    // async window it wrote the backup into the last snapshot; inherit those so
    // the new snapshot covers every currently-tracked file (CC phase-3 parity).
    const lastSnapshot = state.snapshots.at(-1);
    if (lastSnapshot) {
      for (const trackingPath of state.trackedFiles) {
        if (trackingPath in trackedFileBackups) continue;
        const inherited = lastSnapshot.trackedFileBackups[trackingPath];
        if (inherited) trackedFileBackups[trackingPath] = inherited;
      }
    }

    const newSnapshot: FileHistorySnapshot = {
      messageId,
      trackedFileBackups,
      timestamp: new Date(),
    };
    const allSnapshots = [...state.snapshots, newSnapshot];
    const updatedState: FileHistoryState = {
      ...state,
      snapshots: allSnapshots.length > MAX_SNAPSHOTS ? allSnapshots.slice(-MAX_SNAPSHOTS) : allSnapshots,
      snapshotSequence: (state.snapshotSequence ?? 0) + 1,
    };
    await saveState(sessionId, updatedState);
  } catch {
    /* best-effort — a snapshot failure never breaks a turn */
  }
}

/** CC fileHistoryCanRestore. */
export async function canRestore(sessionId: string, messageId: string): Promise<boolean> {
  if (!isEnabled()) return false;
  const state = await loadState(sessionId);
  return state.snapshots.some((snapshot) => snapshot.messageId === messageId);
}

/** CC findLast snapshot for a message (the latest occurrence wins). */
function findTargetSnapshot(state: FileHistoryState, messageId: string): FileHistorySnapshot | undefined {
  for (let i = state.snapshots.length - 1; i >= 0; i--) {
    if (state.snapshots[i].messageId === messageId) return state.snapshots[i];
  }
  return undefined;
}

/** CC getBackupFileNameFirstVersion — the v1 backup (file name or null marker)
 *  is the pre-tracking state; rewinds fall back to it when the file wasn't
 *  tracked at the target message. */
function getBackupFileNameFirstVersion(trackingPath: string, state: FileHistoryState): string | null | undefined {
  for (const snapshot of state.snapshots) {
    const backup = snapshot.trackedFileBackups[trackingPath];
    if (backup !== undefined && backup.version === 1) {
      return backup.backupFileName;
    }
  }
  return undefined;
}

/** CC applySnapshot — restore every tracked file to the version recorded at the
 *  target snapshot (null marker → delete), only writing when the live file
 *  differs from the backup (checkOriginFileChanged). Returns the changed paths. */
async function applySnapshot(
  sessionId: string,
  state: FileHistoryState,
  targetSnapshot: FileHistorySnapshot
): Promise<string[]> {
  const filesChanged: string[] = [];
  for (const trackingPath of state.trackedFiles) {
    try {
      const filePath = maybeExpandFilePath(trackingPath);
      const targetBackup = targetSnapshot.trackedFileBackups[trackingPath];
      const backupFileName: string | null | undefined = targetBackup
        ? targetBackup.backupFileName
        : getBackupFileNameFirstVersion(trackingPath, state);

      if (backupFileName === undefined) {
        // Error resolving the backup, so don't touch the file.
        continue;
      }

      if (backupFileName === null) {
        // File did not exist at the target version; delete it if present.
        try {
          await unlink(filePath);
          filesChanged.push(filePath);
          logFileOp(sessionId, 'rewind_delete', filePath);
        } catch (e: unknown) {
          if (!isENOENT(e)) throw e;
        }
        continue;
      }

      if (await checkOriginFileChanged(filePath, backupFileName, sessionId)) {
        await restoreBackup(filePath, backupFileName, sessionId);
        filesChanged.push(filePath);
        logFileOp(sessionId, 'rewind', filePath);
      }
    } catch {
      /* best-effort per file */
    }
  }
  return filesChanged;
}

/** CC fileHistoryRewind — restore the tree to the state before `messageId`. */
export async function rewind(sessionId: string, messageId: string): Promise<{ changed: string[]; found: boolean }> {
  if (!isEnabled()) return { changed: [], found: false };
  const state = await loadState(sessionId);
  const targetSnapshot = findTargetSnapshot(state, messageId);
  if (!targetSnapshot) return { changed: [], found: false };
  const changed = await applySnapshot(sessionId, state, targetSnapshot);
  return { changed, found: true };
}

/** CC fileHistoryGetDiffStats — what a rewind to `messageId` would change
 *  (dry-run, no writes). */
export async function getDiffStats(sessionId: string, messageId: string): Promise<DiffStats> {
  if (!isEnabled()) return undefined;
  const state = await loadState(sessionId);
  const targetSnapshot = findTargetSnapshot(state, messageId);
  if (!targetSnapshot) return undefined;

  const results = await Promise.all(
    Array.from(state.trackedFiles, async (trackingPath) => {
      try {
        const filePath = maybeExpandFilePath(trackingPath);
        const targetBackup = targetSnapshot.trackedFileBackups[trackingPath];
        const backupFileName: string | null | undefined = targetBackup
          ? targetBackup.backupFileName
          : getBackupFileNameFirstVersion(trackingPath, state);

        if (backupFileName === undefined) return null;
        const stats = await computeDiffStatsForFile(sessionId, filePath, backupFileName);
        if (stats?.insertions || stats?.deletions) return { filePath, stats };
        if (backupFileName === null && (await pathExists(filePath))) {
          // Zero-byte file created after snapshot: counts as changed even
          // though diffLines reports 0/0.
          return { filePath, stats };
        }
        return null;
      } catch {
        return null;
      }
    })
  );

  const filesChanged: string[] = [];
  let insertions = 0;
  let deletions = 0;
  for (const r of results) {
    if (!r) continue;
    filesChanged.push(r.filePath);
    insertions += r.stats?.insertions || 0;
    deletions += r.stats?.deletions || 0;
  }
  return { filesChanged, insertions, deletions };
}

/** CC fileHistoryHasAnyChanges — lightweight boolean-only rewind check. */
export async function hasAnyChanges(sessionId: string, messageId: string): Promise<boolean> {
  if (!isEnabled()) return false;
  const state = await loadState(sessionId);
  const targetSnapshot = findTargetSnapshot(state, messageId);
  if (!targetSnapshot) return false;

  for (const trackingPath of state.trackedFiles) {
    try {
      const filePath = maybeExpandFilePath(trackingPath);
      const targetBackup = targetSnapshot.trackedFileBackups[trackingPath];
      const backupFileName: string | null | undefined = targetBackup
        ? targetBackup.backupFileName
        : getBackupFileNameFirstVersion(trackingPath, state);

      if (backupFileName === undefined) continue;
      if (backupFileName === null) {
        // Backup says the file did not exist; probe via stat.
        if (await pathExists(filePath)) return true;
        continue;
      }
      if (await checkOriginFileChanged(filePath, backupFileName, sessionId)) return true;
    } catch {
      /* best-effort */
    }
  }
  return false;
}

/** CC computeDiffStatsForFile. */
async function computeDiffStatsForFile(
  sessionId: string,
  originalFile: string,
  backupFileName: string | null
): Promise<{ filesChanged: string[]; insertions: number; deletions: number }> {
  const filesChanged: string[] = [];
  let insertions = 0;
  let deletions = 0;
  try {
    const backupPath = backupFileName ? resolveBackupPath(backupFileName, sessionId) : undefined;
    const [originalContent, backupContent] = await Promise.all([
      readFileAsyncOrNull(originalFile),
      backupPath ? readFileAsyncOrNull(backupPath) : null,
    ]);

    if (originalContent === null && backupContent === null) {
      return { filesChanged, insertions, deletions };
    }

    filesChanged.push(originalFile);

    const changes = diffLines(originalContent ?? '', backupContent ?? '');
    changes.forEach((c) => {
      if (c.added) insertions += c.count || 0;
      if (c.removed) deletions += c.count || 0;
    });
  } catch {
    /* best-effort */
  }

  return { filesChanged, insertions, deletions };
}

/** Per-message snapshot summary (the /file-history route shape). Each row's
 *  filesChanged/insertions/deletions = the diff a rewind to that message would
 *  apply (CC getDiffStats semantics). */
export async function list(sessionId: string): Promise<MessageSnapshot[]> {
  const state = await loadState(sessionId);
  const out: MessageSnapshot[] = [];
  for (const s of state.snapshots) {
    const stats = await getDiffStats(sessionId, s.messageId);
    out.push({
      messageId: s.messageId,
      timestamp: new Date(String(s.timestamp)).getTime() || 0,
      filesChanged: stats?.filesChanged?.length ?? 0,
      insertions: stats?.insertions ?? 0,
      deletions: stats?.deletions ?? 0,
    });
  }
  return out;
}

/** Async read that swallows all errors and returns null (best-effort). */
async function readFileAsyncOrNull(path: string): Promise<string | null> {
  try {
    return await nodeReadFile(path, 'utf-8');
  } catch {
    return null;
  }
}
