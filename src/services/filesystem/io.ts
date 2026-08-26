/** Read / write / find / list / diff / rollback against the user's working
 *  tree. All paths resolve()ed up front so the agent's relative paths land
 *  in the right place. The pre-write backup side-effect lives in
 *  message-history.ts; this module calls `track` before writing. */
import { mkdir, readFile as nodeReadFile, writeFile as nodeWriteFile, readdir, stat } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { structuredPatch, formatPatch } from 'diff';
import fg from 'fast-glob';
import { isBinaryFile } from 'isbinaryfile';
import { logFileOp } from '@/services/session/operations-logger.js';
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

function buildGitDiff(absPath: string, oldContent: string, newContent: string): string {
  const relPath = relative(process.cwd(), absPath).replace(/\\/g, '/');
  const patch = structuredPatch(`a/${relPath}`, `b/${relPath}`, oldContent, newContent);
  (patch as any).isGit = true;
  return formatPatch(patch);
}

/** Read file: full text or line range. CC `FileReadTool` parity —
 *  two-tier limit (256 KB pre-read, 25K-token post-read) with env var
 *  override; binary files rejected with a size message. */
export async function readFile(path: string, sessionId: string, opts?: ReadOptions): Promise<string | ReadLinesResult> {
  const rp = resolve(path);
  let stat: import('node:fs').Stats;
  try {
    stat = await (await import('node:fs/promises')).stat(rp);
  } catch {
    return 'Not found: ' + path;
  }
  // CC `MAX_OUTPUT_SIZE` 256 KB pre-read check (limits.ts:5-7). Throws
  // rather than truncates — the LLM gets a tiny error tool-result and
  // retries with offset/limit (CC limits.ts:9-14 rationale).
  if (stat.size > MAX_OUTPUT_SIZE) {
    const err =
      `Error: ${path} is too large (${stat.size} bytes > ${MAX_OUTPUT_SIZE} byte cap). ` +
      `Use offset and limit parameters to read specific portions, or search for specific content instead.`;
    logFileOp(sessionId, 'read_oversize', `${path} ${stat.size}B`);
    return err;
  }
  let buf: Buffer;
  try {
    buf = await nodeReadFile(rp);
  } catch {
    return 'Not found: ' + path;
  }
  // Without this guard a 50MB ZIP would land in the LLM context as UTF-8 replacement chars.
  if (await isBinaryFile(buf, buf.length)) {
    return (
      `Error: ${path} appears to be a binary file (${buf.length} bytes). ` +
      `Use a specialized skill (pdf, xlsx, etc.) for binary content.`
    );
  }
  const text = buf.toString('utf-8');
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

/** Write content and back up the pre-write state (unless opts.noGit) — CC
 *  `fileHistoryTrackEdit` parity: the pre-edit content becomes the v1 backup
 *  (once), retroactively tracked into this message's snapshot so a rewind to
 *  the message restores the pre-edit state. Returns a unified diff for display.
 *  Modes: full overwrite, line-range replace (lines=0 = pure insert). For CRLF
 *  files the spliced content is normalized so every line ends with `\r\n` —
 *  otherwise a mixed-ending file makes the diff look like every line changed.
 *  Bounds-checked in line-range mode. */
export async function writeFile(
  path: string,
  content: string,
  sessionId: string,
  opts?: WriteOptions
): Promise<WriteResult> {
  const rp = resolve(path);
  const dirP = join(rp, '..');
  await mkdir(dirP, { recursive: true });

  const fileExists = await pathExists(rp);
  const oldContent = fileExists ? await nodeReadFile(rp, 'utf-8') : '';
  const oldTotalLines =
    oldContent.length === 0 ? 0 : oldContent.split('\n').length - (oldContent.endsWith('\n') ? 1 : 0);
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

  const newTotalLines =
    finalContent.length === 0 ? 0 : finalContent.split('\n').length - (finalContent.endsWith('\n') ? 1 : 0);

  return {
    diff: buildGitDiff(rp, oldContent, finalContent),
    mode,
    oldTotalLines,
    newTotalLines,
    contentBytes: Buffer.byteLength(finalContent, 'utf-8'),
  };
}

export async function exists(path: string): Promise<boolean> {
  return pathExists(resolve(path));
}

export async function getFileSize(path: string): Promise<number> {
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
