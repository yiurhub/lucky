/** Read / write / find / list / diff / rollback against the user's working
 *  tree. All paths resolve()ed up front so the agent's relative paths land
 *  in the right place. The pre-write backup side-effect lives in
 *  message-history.ts; this module calls `track` before writing.
 *
 *  Model-facing IO goes through the dsh filesystem seam (src/dsh/fs.ts) when
 *  the host is booted — resolve/stat/read/write ride ctx.fs, mutation guards
 *  come from the fs-observation-policy, and fs/observed records land under the
 *  session's twin. Without a host (pure CLI command mode) the direct node:fs
 *  path below is the fallback. */
import { mkdir, readFile as nodeReadFile, writeFile as nodeWriteFile, readdir, stat } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { structuredPatch, formatPatch } from 'diff';
import fg from 'fast-glob';
import { isBinaryFile } from 'isbinaryfile';
import { logFileOp } from '@/services/session/operations-logger.js';
import { decodeBuffer } from '@/utils/bash/decode.js';
import { hasFsSeam, seamErrorCode, seamReadBytesAt, seamStat, seamWrite, seamWriteGuarded } from '@/dsh/fs.js';
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  MAX_OUTPUT_SIZE,
  resolveMaxTokens,
  type ReadLinesResult,
  type ReadOptions,
  type WriteOptions,
  type WriteResult,
} from './limits.js';
import { pathExists, snapshotFile } from './snapshot.js';
import { trackEdit } from './message-history.js';
import logger from '@/utils/logger.js';

const log = logger('fs');

/** One-shot notice that a call took the direct node:fs path — the seam is the
 *  expected route, so repeated fallback use would otherwise slip by silently. */
let warnedFallback = false;
function noticeFallback(): void {
  if (warnedFallback) return;
  warnedFallback = true;
  log.warn('dsh fs seam unavailable — file IO on the direct node:fs path (CLI command mode)');
}

/** Unified "git-style" patch for tool results and the diff/rollback CLI,
 *  keyed by a repo-relative path. Shared by the write path (both the seam and
 *  the direct one) and the edit tool's seam splice. */
export function buildGitDiff(absPath: string, oldContent: string, newContent: string): string {
  const relPath = relative(process.cwd(), absPath).replace(/\\/g, '/');
  const patch = structuredPatch(`a/${relPath}`, `b/${relPath}`, oldContent, newContent);
  (patch as any).isGit = true;
  return formatPatch(patch);
}

/** CC `MAX_OUTPUT_SIZE` 256 KB pre-read rejection message. Throws rather than
 *  truncates — the LLM gets a tiny error tool-result and retries with
 *  offset/limit (CC limits.ts:9-14 rationale). */
function oversizeError(path: string, size: number): string {
  return (
    `Error: ${path} is too large (${size} bytes > ${MAX_OUTPUT_SIZE} byte cap). ` +
    `Use offset and limit parameters to read specific portions, or search for specific content instead.`
  );
}

/** Decode read bytes to model-facing text: binary files rejected with a size
 *  message (a 50MB ZIP would otherwise land in context as replacement chars),
 *  non-UTF-8 text falls back to GBK (Windows legacy encodings). */
async function decodeRead(path: string, buf: Buffer): Promise<string | { error: string }> {
  if (await isBinaryFile(buf, buf.length)) {
    return {
      error:
        `Error: ${path} appears to be a binary file (${buf.length} bytes). ` +
        `Use a specialized skill (pdf, xlsx, etc.) for binary content.`,
    };
  }
  return decodeBuffer(buf);
}

/** Shared read tail: line windowing and the CC post-read token cap, applied to
 *  the decoded text whichever read path produced it. */
async function finishRead(
  path: string,
  sessionId: string,
  text: string,
  opts: ReadOptions | undefined
): Promise<string | ReadLinesResult> {
  if (opts?.startLine !== undefined) {
    // Drop a single trailing empty element so totalLines matches *visible* line count for files ending in "\n".
    let all = text.split('\n');
    if (all.length > 0 && all[all.length - 1] === '') all.pop();
    const end = opts.lines ? opts.startLine + opts.lines : all.length;
    logFileOp(sessionId, 'read_lines', `${path} L${opts.startLine}-${end}`);
    return { lines: all.slice(opts.startLine, end), hasMore: end < all.length, totalLines: all.length };
  }
  // CC `validateContentTokens` (FileReadTool.ts:178) post-read token cap.
  // 4 chars ≈ 1 token (BPE average) is CC's rough estimate; Lucky's
  // countTokens() in src/utils/token-utils.ts is the same BPE path the
  // LLM uses, so we lean on it for accuracy over the 4-chars shortcut.
  const maxTokens = resolveMaxTokens(opts?.tokens);
  const tokCount = await import('@/utils/token/count.js').then((m) => m.countTokens(text));
  if (tokCount > maxTokens) {
    const err =
      `Error: File content (${tokCount} tokens) exceeds maximum allowed tokens (${maxTokens}). ` +
      `Use offset and limit parameters to read specific portions of the file, or search for specific content instead of reading the whole file.`;
    logFileOp(sessionId, 'read_overtokens', `${path} ${tokCount}t`);
    return err;
  }
  logFileOp(sessionId, 'read', path);
  return text;
}

/** Read file: full text or line range. CC `FileReadTool` parity —
 *  two-tier limit (256 KB pre-read, 25K-token post-read) with env var
 *  override; binary files rejected with a size message. */
export async function readFile(path: string, sessionId: string, opts?: ReadOptions): Promise<string | ReadLinesResult> {
  const rp = resolve(path);
  if (hasFsSeam()) {
    try {
      // The stat doubles as the read-window guard: the oversize rejection
      // stays byte-identical with the CC message, and the observed version
      // is what authorizes this session's next guarded write.
      const probe = await seamStat(sessionId, path, { cwd: opts?.cwd, signal: opts?.signal });
      if (!probe || probe.info.type !== 'file') return 'Not found: ' + path;
      if ((probe.info.size ?? 0) > MAX_OUTPUT_SIZE) {
        logFileOp(sessionId, 'read_oversize', `${path} ${probe.info.size}B`);
        return oversizeError(path, probe.info.size ?? 0);
      }
      const { bytes } = await seamReadBytesAt(
        sessionId,
        probe.target,
        probe.info.version,
        MAX_OUTPUT_SIZE,
        opts
      );
      const decoded = await decodeRead(path, Buffer.from(bytes));
      if (typeof decoded === 'object') return decoded.error;
      return await finishRead(path, sessionId, decoded, opts);
    } catch (e) {
      const code = seamErrorCode(e);
      if (code === 'FS_NOT_FOUND' || code === 'FS_NOT_REGULAR_FILE') return 'Not found: ' + path;
      if (code === 'FS_TOO_LARGE') return oversizeError(path, MAX_OUTPUT_SIZE);
      logFileOp(sessionId, 'read_error', `${path} ${code ?? String(e)}`);
      return `Error: cannot read ${path}: ${(e as Error)?.message ?? String(e)}`;
    }
  }
  noticeFallback();
  let stat: import('node:fs').Stats;
  try {
    stat = await (await import('node:fs/promises')).stat(rp);
  } catch {
    return 'Not found: ' + path;
  }
  if (stat.size > MAX_OUTPUT_SIZE) {
    logFileOp(sessionId, 'read_oversize', `${path} ${stat.size}B`);
    return oversizeError(path, stat.size);
  }
  let buf: Buffer;
  try {
    buf = await nodeReadFile(rp);
  } catch {
    return 'Not found: ' + path;
  }
  const decoded = await decodeRead(path, buf);
  if (typeof decoded === 'object') return decoded.error;
  return await finishRead(path, sessionId, decoded, opts);
}

function lineOffset(text: string, i: number): number {
  if (i <= 0) return 0;
  let off = 0;
  for (let k = 0; k < i; k++) {
    const nl = text.indexOf('\n', off);
    if (nl === -1) return text.length;
    off = nl + 1;
  }
  return off;
}

/** Replace [startLine, startLine + lines) with `content`. Auto-appends the file's line terminator
 *  when `content` lacks a trailing newline and more file content follows, so the insert doesn't
 *  glue onto the next kept line. Splice at EOF is left alone so `lines=0` stays a clean append. */
function applyLineEdit(text: string, startLine: number, lines: number, content: string): string {
  const start = lineOffset(text, startLine);
  const end = lineOffset(text, startLine + lines);
  const tail = text.slice(end);
  const term = text.includes('\r\n') ? '\r\n' : '\n';
  const needsSep = !content.endsWith('\n') && tail.length > 0;
  const normalized = needsSep ? content + term : content;
  return text.slice(0, start) + normalized + tail;
}

/** CC-visible line count: split-form, matching the historical formula (a
 *  trailing newline does not start a new line). */
export function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/** Map a seam write failure to a model-actionable message: the observation
 *  policy's two guard codes carry the upstream remedy, a sandbox denial names
 *  the fence, everything else passes the provider text through. */
function writeError(path: string, e: unknown): Error {
  const code = seamErrorCode(e);
  const message = (e as Error)?.message ?? String(e);
  if (code === 'FS_NOT_OBSERVED') return new Error(`Error: cannot write "${path}" without reading it first — read the file, then retry.`);
  if (code === 'FS_STALE_VERSION') return new Error(`Error: "${path}" changed since it was read — re-read the file, then retry.`);
  if (code === 'FS_SANDBOX_DENIED')
    return new Error(
      `Error: file write denied by the sandbox (workspace-write allows the session workspace and platform temp areas): ${path}`
    );
  return new Error(`Error: cannot write ${path}: ${message}`);
}

/** Write content and back up the pre-write state (unless opts.noGit) — CC
 *  `fileHistoryTrackEdit` parity: the pre-edit content becomes the v1 backup
 *  (once), retroactively tracked into this message's snapshot so a rewind to
 *  the message restores the pre-edit state. Returns a unified diff for display.
 *  Modes: full overwrite, line-range replace (lines=0 = pure insert). For CRLF
 *  files the spliced content is normalized so every line ends with `\r\n` —
 *  otherwise a mixed-ending file makes the diff look like every line changed.
 *  Bounds-checked in line-range mode.
 *
 *  Full overwrite goes through the dsh seam when the host is up: the
 *  fs/write-intent waterfall supplies the guard (read-before-write for an
 *  observed file), the provider publishes atomically, and the LF-normalized
 *  before/after pair is the diff basis. The rewind backup (file-history ring)
 *  is lucky-internal and stays on the direct path. */
export async function writeFile(
  path: string,
  content: string,
  sessionId: string,
  opts?: WriteOptions
): Promise<WriteResult> {
  const rp = resolve(path);

  if (opts?.startLine === undefined && hasFsSeam()) {
    // Transparent pre-write snapshot (rewind data source) before the file is
    // overwritten — a failed snapshot never blocks the write.
    if (!opts?.noGit) await trackEdit(sessionId, rp);
    try {
      const outcome = await seamWrite(sessionId, path, content, {
        cwd: opts?.cwd,
        signal: opts?.signal,
        widerMode: opts?.widerMode,
      });
      const before = outcome.before ?? '';
      logFileOp(sessionId, 'write', path, content.length);
      return {
        diff: buildGitDiff(rp, before, outcome.after),
        mode: 'overwrite',
        oldTotalLines: countLines(before),
        newTotalLines: countLines(outcome.after),
        contentBytes: Buffer.byteLength(content, 'utf-8'),
      };
    } catch (e) {
      throw writeError(path, e);
    }
  }

  noticeFallback();
  const dirP = join(rp, '..');
  await mkdir(dirP, { recursive: true });

  const fileExists = await pathExists(rp);
  const oldContent = fileExists ? await nodeReadFile(rp, 'utf-8') : '';
  const oldTotalLines = countLines(oldContent);
  let finalContent: string;
  let mode: 'overwrite' | 'replace';

  if (opts?.startLine !== undefined) {
    if (opts.lines === undefined) {
      throw new Error('writeFile: startLine requires lines (count of lines to replace)');
    }
    if (!fileExists) {
      throw new Error(`writeFile: cannot line-edit; file does not exist: ${path}`);
    }
    // Catches stale/guessed line counts from prior edits; pure inserts (lines=0) skip this check.
    if (opts.lines > 0 && opts.startLine + opts.lines > oldTotalLines) {
      throw new Error(
        `writeFile: line range out of bounds for ${path}: ` +
          `startLine=${opts.startLine} + lines=${opts.lines} = ${opts.startLine + opts.lines}, ` +
          `but file has only ${oldTotalLines} line(s). ` +
          `Re-read the file to refresh line indices before retrying.`
      );
    }
    finalContent = applyLineEdit(oldContent, opts.startLine, opts.lines, content);
    if (oldContent.includes('\r\n')) {
      finalContent = finalContent.replace(/(?<!\r)\n/g, '\r\n');
    }
    if (!opts?.noGit) await trackEdit(sessionId, rp);
    await nodeWriteFile(rp, finalContent, 'utf-8');
    logFileOp(sessionId, 'write_lines', `${path} L${opts.startLine}+${opts.lines}`);
    mode = 'replace';
  } else {
    if (!opts?.noGit) await trackEdit(sessionId, rp);
    await nodeWriteFile(rp, content);
    finalContent = content;
    logFileOp(sessionId, 'write', path, content.length);
    mode = 'overwrite';
  }

  return {
    diff: buildGitDiff(rp, oldContent, finalContent),
    mode,
    oldTotalLines,
    newTotalLines: countLines(finalContent),
    contentBytes: Buffer.byteLength(finalContent, 'utf-8'),
  };
}

export async function exists(path: string): Promise<boolean> {
  return pathExists(resolve(path));
}

/** Owner placeholder for seam calls with no session in scope — the
 *  observation policy ignores records without a derivable owner, matching
 *  upstream agentless behavior. */
const OWNERLESS_SID = '';

/** File size in bytes, -1 when absent. Routed through the seam stat when the
 *  host is up (the probe records the observation), else a direct stat. */
export async function getFileSize(path: string, sessionId?: string, opts?: ReadOptions): Promise<number> {
  if (hasFsSeam()) {
    try {
      const probe = await seamStat(sessionId ?? OWNERLESS_SID, path, { cwd: opts?.cwd, signal: opts?.signal });
      return probe?.info.size ?? -1;
    } catch {
      return -1;
    }
  }
  try {
    return (await stat(resolve(path))).size;
  } catch {
    return -1;
  }
}

// Industry-standard skips; honoring a full .gitignore would need a parser — more machinery than this is worth.
const BUILTIN_IGNORES = ['**/node_modules/**', '**/.git/**'];

/** Walk `dirPath` and return all file paths. Skips node_modules + .git. */
export async function listFiles(dirPath: string): Promise<string[]> {
  return fg('**/*', {
    cwd: resolve(dirPath),
    onlyFiles: true,
    dot: false,
    followSymbolicLinks: false,
    suppressErrors: true,
    ignore: BUILTIN_IGNORES,
  });
}

export async function findFiles(keyword: string): Promise<string[]> {
  return (await listFiles('.')).filter((f) => f.toLowerCase().includes(keyword.toLowerCase()));
}

/** List every saved backup version across all tracked files in a session —
 *  derived from the state's trackedFileBackups (backup filenames are path
 *  hashes; the state maps them back to paths). CC fileHistory parity. */
export async function fileHistory(
  sessionId: string
): Promise<Array<{ path: string; hash: string; version: string; timestamp: number }>> {
  const { loadState } = await import('./message-history.js');
  const state = await loadState(sessionId);
  const out: Array<{ path: string; hash: string; version: string; timestamp: number }> = [];
  const seen = new Set<string>();
  for (const snapshot of state.snapshots) {
    for (const [trackingPath, backup] of Object.entries(snapshot.trackedFileBackups)) {
      if (backup.backupFileName === null) continue;
      const key = `${trackingPath}@v${backup.version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const absPath = isAbsolutePath(trackingPath) ? trackingPath : join(process.cwd(), trackingPath);
      const hash = backup.backupFileName.slice(0, backup.backupFileName.indexOf('@v'));
      out.push({
        path: absPath,
        hash,
        version: String(backup.version),
        timestamp: backup.backupTime instanceof Date ? backup.backupTime.getTime() : 0,
      });
    }
  }
  out.sort((a, b) => a.timestamp - b.timestamp);
  for (const r of out) console.log(`  v${r.version}  ${r.hash}  ${new Date(r.timestamp).toLocaleString()}  ${r.path}`);
  return out;
}

function isAbsolutePath(p: string): boolean {
  return /^([a-zA-Z]:[\\/]|[\\/])/.test(p);
}

/** Show the unified diff between two versions of a file. */
export async function diff(path: string, ref1: string, ref2: string, sessionId: string): Promise<string> {
  const rp = resolve(path);
  const f1 = await snapshotFile(sessionId, rp, ref1);
  const f2 = await snapshotFile(sessionId, rp, ref2);
  if (!f1 || !f2) {
    console.log(`Version not found: ${!f1 ? ref1 : ref2}`);
    return '';
  }
  const c1 = await nodeReadFile(f1, 'utf-8');
  const c2 = await nodeReadFile(f2, 'utf-8');
  const out = buildGitDiff(rp, c1, c2);
  console.log(out);
  return out;
}

/** Restore a file to a previously saved version. */
export async function rollback(path: string, ref: string, sessionId: string): Promise<boolean> {
  const rp = resolve(path);
  const f = await snapshotFile(sessionId, rp, ref);
  if (!f) {
    console.log(`Version ${ref} not found for ${path}`);
    return false;
  }
  const content = await nodeReadFile(f, 'utf-8');
  const dirP = join(rp, '..');
  await mkdir(dirP, { recursive: true });
  await nodeWriteFile(rp, content);
  logFileOp(sessionId, 'rollback', `${path} → ${ref}`);
  console.log(`Rolled back ${path} to ${ref}`);
  return true;
}

// Suppress unused-import warning — kept here for callers that pull DEFAULT_MAX_OUTPUT_TOKENS via the barrel.
export { DEFAULT_MAX_OUTPUT_TOKENS };
