/** CC fileHistory backup layer (Claude-Code/src/utils/fileHistory.ts) —
 *  ported. Backups live FLAT in `~/.lucky/file-history/<sessionId>/` under the
 *  deterministic name `sha256(path).slice(0,16)@v<n>`; each version is a full
 *  copy of the file at that point (copyFile, no content hashing — CC never
 *  dedupes). A null backupFileName marks "file did not exist at this version". */
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { getLuckyDir } from '@/config/index.js';

export type BackupFileName = string | null;

export interface FileHistoryBackup {
  backupFileName: BackupFileName;
  version: number;
  backupTime: Date;
}

/** CC getBackupFileName — deterministic path-hash + version. */
export function getBackupFileName(filePath: string, version: number): string {
  const fileNameHash = createHash('sha256').update(filePath).digest('hex').slice(0, 16);
  return `${fileNameHash}@v${version}`;
}

/** CC resolveBackupPath. */
export function resolveBackupPath(backupFileName: string, sessionId: string): string {
  return join(getLuckyDir(), 'file-history', sessionId, backupFileName);
}

/** Resolve a versioned backup for `absPath` directly (the backup name embeds
 *  the path hash + version, so no directory scan is needed). */
export async function snapshotFile(sessionId: string, absPath: string, ref: string): Promise<string | null> {
  const version = Number(String(ref).replace(/^.*@v/, '').replace(/^v/, ''));
  if (!Number.isFinite(version) || version < 1) return null;
  const p = resolveBackupPath(getBackupFileName(absPath, version), sessionId);
  try {
    await stat(p);
    return p;
  } catch {
    return null;
  }
}

/** CC createBackup — stat first (ENOENT → null marker, so "source missing" is
 *  distinct from "backup dir missing"), copyFile (lazy mkdir), chmod to
 *  preserve the source's permissions. */
export async function createBackup(filePath: string, version: number, sessionId: string): Promise<FileHistoryBackup> {
  const backupFileName = getBackupFileName(filePath, version);
  const backupPath = resolveBackupPath(backupFileName, sessionId);

  let srcStats: import('node:fs').Stats;
  try {
    srcStats = await stat(filePath);
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { backupFileName: null, version, backupTime: new Date() };
    }
    throw e;
  }

  // copyFile preserves content and avoids reading the whole file into the JS
  // heap. Lazy mkdir: 99% of calls hit the fast path (dir exists); on ENOENT,
  // mkdir then retry.
  try {
    await copyFile(filePath, backupPath);
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    await mkdir(dirname(backupPath), { recursive: true });
    await copyFile(filePath, backupPath);
  }

  await chmod(backupPath, srcStats.mode);
  return { backupFileName, version, backupTime: new Date() };
}

/** CC restoreBackup — stat the backup first (ENOENT → bail), copyFile (lazy
 *  mkdir), chmod to restore the backup's permissions. */
export async function restoreBackup(filePath: string, backupFileName: string, sessionId: string): Promise<void> {
  const backupPath = resolveBackupPath(backupFileName, sessionId);

  let backupStats: import('node:fs').Stats;
  try {
    backupStats = await stat(backupPath);
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }

  try {
    await copyFile(backupPath, filePath);
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    await mkdir(dirname(filePath), { recursive: true });
    await copyFile(backupPath, filePath);
  }

  await chmod(filePath, backupStats.mode);
}

/** CC checkOriginFileChanged — stat comparison (mode/size/mtimeMs) with a
 *  content-compare fallback. One exists / one missing → changed; both missing →
 *  unchanged; original older than the backup → unchanged (mtime optimization). */
export async function checkOriginFileChanged(
  originalFile: string,
  backupFileName: string,
  sessionId: string,
  originalStatsHint?: import('node:fs').Stats
): Promise<boolean> {
  const backupPath = resolveBackupPath(backupFileName, sessionId);

  let originalStats: import('node:fs').Stats | null = originalStatsHint ?? null;
  if (!originalStats) {
    try {
      originalStats = await stat(originalFile);
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return true;
    }
  }
  let backupStats: import('node:fs').Stats | null = null;
  try {
    backupStats = await stat(backupPath);
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return true;
  }

  // One exists, one missing → changed
  if ((originalStats === null) !== (backupStats === null)) return true;
  // Both missing → no change
  if (originalStats === null || backupStats === null) return false;

  // Permission / size drift is a change even with identical content.
  if (originalStats.mode !== backupStats.mode || originalStats.size !== backupStats.size) return true;

  // If the original's mtime predates the backup, content cannot differ.
  if (originalStats.mtimeMs < backupStats.mtimeMs) return false;

  // Expensive content comparison.
  try {
    const { readFile } = await import('node:fs/promises');
    const [originalContent, backupContent] = await Promise.all([
      readFile(originalFile, 'utf-8'),
      readFile(backupPath, 'utf-8'),
    ]);
    return originalContent !== backupContent;
  } catch {
    // File deleted between stat and read → treat as changed.
    return true;
  }
}

/** Read a backup's content (null when the marker is null or the file is gone). */
export async function readBackupContent(sessionId: string, backupFileName: BackupFileName): Promise<string | null> {
  if (backupFileName === null) return null;
  try {
    const { readFile } = await import('node:fs/promises');
    return await readFile(resolveBackupPath(backupFileName, sessionId), 'utf-8');
  } catch {
    return null;
  }
}

export async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Remove the entire file-history tree for a session. Called on session
 *  deletion. No-op when the session never wrote anything. */
export async function removeSessionFileHistory(sessionId: string): Promise<void> {
  const dir = join(getLuckyDir(), 'file-history', sessionId);
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {}
}
