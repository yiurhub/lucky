/** Lucky file IO on the dsh filesystem seam (ctx.fs).
 *
 *  Tool-layer shape mirrors @deepseek-ai/dsh-tool-fs (read/write/edit) and
 *  dsh-tool-str-replace-editor (intent → stat → read → guarded write): resolve,
 *  the fs/write-intent / fs/edit-intent waterfalls, the provider mutation, and
 *  the fs/observed record. The mounted fs-observation-policy turns those
 *  records into read-before-write and replaceIfVersion guards; the owner is
 *  the session's dsh twin session, so lucky and dsh-native turns of one
 *  session share a single observed-state map.
 *
 *  Fallback: the host may not be booted (pure CLI command mode) — callers
 *  check {@link hasFsSeam} first and keep their direct node:fs path when
 *  false, so `lucky fs write` etc. stay functional without a host.
 *
 *  Upstream interfaces are peer-only for lucky src (tool-registry convention),
 *  so the vocabulary is mirrored as structural faces and every service access
 *  goes through a cast. Reads return raw bytes or raw text; decoding, binary
 *  rejection and presentation stay lucky-side. */
import { mkdir, readFile as nodeReadFile, writeFile as nodeWriteFile, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { formatPatch, structuredPatch } from 'diff';
import { isBinaryFile } from 'isbinaryfile';
import { getDshContext, isDshHostReady } from './host.js';
import { getDshSession } from './loop.js';
import { decodeBuffer } from '@lucky/util-core/bash/decode.js';
import logger from '@lucky/util-core/logger.js';

const log = logger('fs');

/** Opaque target identity from `fs.resolve` — the key is backend-owned and
 *  never parsed lucky-side (upstream FsTarget). */
export interface SeamTarget {
  targetKey: string;
  displayPath: string;
}

/** `fs.stat` metadata (upstream FsInfo). */
export interface SeamInfo {
  version: string;
  type: 'file' | 'directory' | 'other';
  size?: number;
}

/** Full-file write outcome (upstream FsWriteOutcome). `before`/`after` are the
 *  LF-normalized basis a consumer computes presentation diffs from; `before`
 *  is null when the file was absent, binary, or above the provider's basis
 *  cap. */
export interface SeamWriteOutcome {
  operation: 'create' | 'update';
  version: string;
  before: string | null;
  after: string;
}

/** Per-call mutation policy (upstream SandboxExecutionPolicy). */
export interface SeamPolicy {
  mode: 'read-only' | 'workspace-write' | 'danger-full-access';
  workspaceRoot: string;
}

/** The provider's stable error taxonomy (upstream FsErrorCode). */
export type SeamErrorCode =
  | 'FS_NOT_FOUND'
  | 'FS_NOT_DIRECTORY'
  | 'FS_NOT_TEXT'
  | 'FS_NOT_REGULAR_FILE'
  | 'FS_TOO_LARGE'
  | 'FS_PERMISSION_DENIED'
  | 'FS_SANDBOX_DENIED'
  | 'FS_IO_ERROR'
  | 'FS_STALE_VERSION'
  | 'FS_NOT_OBSERVED'
  | 'FS_AMBIGUOUS_EDIT'
  | 'FS_EDIT_NOT_FOUND'
  | 'FS_ABORTED';

/** Typed seam failure carrying the provider's FsErrorCode so callers route on
 *  the code without importing the peer package's error class. */
export class SeamFsError extends Error {
  constructor(
    message: string,
    readonly code: SeamErrorCode
  ) {
    super(message);
    this.name = 'SeamFsError';
  }
}

/** Extract an FsErrorCode off any thrown seam error (FsError instances carry
 *  `code`; anything else is unclassified). */
export function seamErrorCode(e: unknown): SeamErrorCode | undefined {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('FS_') ? (code as SeamErrorCode) : undefined;
}

/** Structural face of the ctx.fs provider surface lucky uses. */
interface FsProviderFace {
  resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<SeamTarget>;
  stat(target: SeamTarget, signal?: AbortSignal): Promise<SeamInfo | undefined>;
  readText(target: SeamTarget, signal?: AbortSignal): Promise<string>;
  readBytes(target: SeamTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array>;
  writeText(
    target: SeamTarget,
    content: string,
    expected?: { kind: 'createIfAbsent' } | { kind: 'replaceIfVersion'; version: string },
    signal?: AbortSignal,
    sandboxPolicy?: SeamPolicy
  ): Promise<SeamWriteOutcome>;
}

/** Structural face of the cordis event surface the fs gate uses (waterfall for
 *  the two intent decisions, emit for the observation record). */
interface FsEventFace {
  waterfall(
    name: 'fs/write-intent' | 'fs/edit-intent',
    target: SeamTarget,
    actor: object | undefined,
    next: () => unknown
  ): Promise<unknown>;
  emit(name: 'fs/observed', target: SeamTarget, observation: object, actor: object | undefined): void;
  get(name: string): unknown;
}

/** Cheap sync check: the seam exists only on a booted host (dsh-base mounts
 *  both the provider and the observation policy). */
export function hasFsSeam(): boolean {
  return isDshHostReady();
}

/** Per-call options: the resolve base for relative paths, cancellation, and an
 *  optional strictly-wider mode for ONE mutation (lucky's plan-file write —
 *  the tool-level plan-mode block is what upstream routes through the
 *  approval step of its escalation flow). */
export interface SeamOpts {
  cwd?: string;
  signal?: AbortSignal;
  widerMode?: SeamPolicy['mode'];
}

/** The observation-policy owner: the session's dsh twin session — the same
 *  object a dsh-native turn carries as `exec.agent.session` — so lucky and
 *  dsh-native turns of one session share one observed-state map. A session
 *  whose twin never materialized falls back to a lucky-local owner object
 *  (the policy only uses it as a WeakMap key); with neither, the actor is
 *  undefined and the policy degrades exactly as upstream does for agentless
 *  calls. */
const localOwners = new Map<string, object>();

function actorFor(sid: string): object | undefined {
  const session = getDshSession(sid);
  if (session) return { agent: { session } };
  // Mirrors the session face the policy service reads: its override scan
  // indexes `events` unguarded and its root resolution reads
  // `session?.header.cwd` (header present, cwd possibly undefined — the
  // configured workspace is the fallback).
  let local = localOwners.get(sid);
  if (!local) {
    local = { luckySessionId: sid, events: [] as unknown[], header: {} };
    localOwners.set(sid, local);
  }
  return { agent: { session: local } };
}

/** The per-call policy for one mutation: the session's standing mode with its
 *  own cwd as the workspace boundary (a session cwd IS its workspace-write
 *  fence). Undefined passes the backend its own default. */
function policyFor(events: FsEventFace, sid: string, opts: SeamOpts): SeamPolicy | undefined {
  const sandbox = events.get('sandboxPolicy') as { resolve(req?: object): SeamPolicy } | undefined;
  if (!sandbox) return undefined;
  const session = (actorFor(sid) as { agent?: { session?: object } } | undefined)?.agent?.session;
  const standing = sandbox.resolve(session ? { session } : {});
  return opts.widerMode ? { ...standing, mode: opts.widerMode } : standing;
}

async function seamCtx(): Promise<{ fs: FsProviderFace; events: FsEventFace }> {
  const ctx = (await getDshContext()) as unknown as Context & { fs?: FsProviderFace };
  if (!ctx.fs) throw new SeamFsError('dsh host has no fs service', 'FS_IO_ERROR');
  return { fs: ctx.fs, events: ctx as unknown as FsEventFace };
}

/** Resolve a path into the stable target (the provider realpaths the deepest
 *  existing ancestor, so aliases share stale guards). */
export async function seamResolve(sid: string, path: string, opts?: SeamOpts): Promise<SeamTarget> {
  const { fs } = await seamCtx();
  return fs.resolve(path, { cwd: opts?.cwd, signal: opts?.signal });
}

/** Resolve + stat one path. Absence is recorded (`fs/observed` absent) so a
 *  later guarded create is authorized — upstream statExisting shape. Returns
 *  null when the path does not exist. */
export async function seamStat(
  sid: string,
  path: string,
  opts?: SeamOpts
): Promise<{ target: SeamTarget; info: SeamInfo } | null> {
  const { fs, events } = await seamCtx();
  const target = await fs.resolve(path, { cwd: opts?.cwd, signal: opts?.signal });
  const info = await fs.stat(target, opts?.signal);
  if (!info) {
    events.emit('fs/observed', target, { kind: 'absent' }, actorFor(sid));
    return null;
  }
  return { target, info };
}

/** Read a whole regular file as raw bytes (no decoding, no binary rejection —
 *  decoding and binary detection stay lucky-side), then record the present
 *  observation with the version the caller stat'ed. */
export async function seamReadBytesAt(
  sid: string,
  target: SeamTarget,
  observedVersion: string,
  maxBytes: number,
  opts?: SeamOpts
): Promise<{ bytes: Uint8Array; displayPath: string }> {
  const { fs, events } = await seamCtx();
  const bytes = await fs.readBytes(target, opts?.signal, maxBytes);
  events.emit('fs/observed', target, { kind: 'present', version: observedVersion }, actorFor(sid));
  return { bytes, displayPath: target.displayPath };
}

/** Read a whole regular file as decoded UTF-8 text (byte-for-byte — binary is
 *  rejected with FS_NOT_TEXT), then record the present observation. */
export async function seamReadTextAt(
  sid: string,
  target: SeamTarget,
  observedVersion: string,
  opts?: SeamOpts
): Promise<{ text: string; displayPath: string }> {
  const { fs, events } = await seamCtx();
  const text = await fs.readText(target, opts?.signal);
  events.emit('fs/observed', target, { kind: 'present', version: observedVersion }, actorFor(sid));
  return { text, displayPath: target.displayPath };
}

/** Create-or-overwrite a whole file. The fs/write-intent waterfall decides the
 *  guard (observed-present → replaceIfVersion at the observed version; unseen →
 *  createIfAbsent, which the provider refuses on an existing file), the
 *  provider publishes atomically, and the resulting version is recorded. */
export async function seamWrite(
  sid: string,
  path: string,
  content: string,
  opts?: SeamOpts
): Promise<SeamWriteOutcome> {
  const { fs, events } = await seamCtx();
  const target = await fs.resolve(path, { cwd: opts?.cwd, signal: opts?.signal });
  const intent = (await events.waterfall('fs/write-intent', target, actorFor(sid), () => undefined)) as
    { kind: 'createIfAbsent' } | { kind: 'replaceIfVersion'; version: string } | undefined;
  const outcome = await fs.writeText(target, content, intent, opts?.signal, policyFor(events, sid, opts ?? {}));
  events.emit('fs/observed', target, { kind: 'present', version: outcome.version }, actorFor(sid));
  return outcome;
}

/** The edit-side guard: consult the fs/edit-intent waterfall first (an
 *  unobserved edit fails fast with FS_NOT_OBSERVED — read-before-edit), then
 *  stat so the caller has a CAS basis even without a policy listener (upstream
 *  replaceInFile order). */
export async function seamEditGuard(
  sid: string,
  path: string,
  opts?: SeamOpts
): Promise<{ target: SeamTarget; version: string; displayPath: string }> {
  const { fs, events } = await seamCtx();
  const target = await fs.resolve(path, { cwd: opts?.cwd, signal: opts?.signal });
  const intent = (await events.waterfall('fs/edit-intent', target, actorFor(sid), () => undefined)) as
    { version: string } | undefined;
  const info = await fs.stat(target, opts?.signal);
  if (!info) {
    events.emit('fs/observed', target, { kind: 'absent' }, actorFor(sid));
    throw new SeamFsError(`The path ${target.displayPath} does not exist.`, 'FS_NOT_FOUND');
  }
  return { target, version: intent?.version ?? info.version, displayPath: target.displayPath };
}

/** The guarded half of an edit: replaceIfVersion write at the guarded version,
 *  then record the resulting version (upstream replaceInFile tail). */
export async function seamWriteGuarded(
  sid: string,
  target: SeamTarget,
  content: string,
  version: string,
  opts?: SeamOpts
): Promise<SeamWriteOutcome> {
  const { fs, events } = await seamCtx();
  const outcome = await fs.writeText(
    target,
    content,
    { kind: 'replaceIfVersion', version },
    opts?.signal,
    policyFor(events, sid, opts ?? {})
  );
  events.emit('fs/observed', target, { kind: 'present', version: outcome.version }, actorFor(sid));
  return outcome;
}

// ── Model-facing read/write presentation (dsh-tool-fs role) ─────────────────
// Read windows, caps, decoding and unified diffs over the seam above — the
// surface the read/write/edit tools and the post-compact fast-resume path
// consume. All file IO rides the seam when the host is up; the direct node:fs
// path below is the no-host fallback (a boot race or hostless mode), noticed
// once per process so it cannot slip by silently.

/** Read caps. 256 KB pre-read rejection (throw, not truncate — the model gets
 *  a tiny error tool-result and retries with a window); 25K-token post-read
 *  cap, overridable per call (`tokens`, the post-compact budget) or via
 *  LUCKY_FILE_READ_MAX_OUTPUT_TOKENS / CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS. */
export const MAX_OUTPUT_SIZE = 0.25 * 1024 * 1024;
export const DEFAULT_MAX_OUTPUT_TOKENS = 25_000;

function getEnvMaxTokens(): number | undefined {
  const override = process.env.LUCKY_FILE_READ_MAX_OUTPUT_TOKENS ?? process.env.CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS;
  if (override) {
    const parsed = parseInt(override, 10);
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

export function resolveMaxTokens(optsTokens?: number): number {
  return optsTokens ?? getEnvMaxTokens() ?? DEFAULT_MAX_OUTPUT_TOKENS;
}

export interface ReadOptions extends SeamOpts {
  startLine?: number;
  lines?: number;
  tokens?: number;
}

export interface ReadLinesResult {
  lines: string[];
  hasMore: boolean;
  totalLines: number;
}

export interface WriteOptions extends SeamOpts {
  startLine?: number;
  lines?: number;
}

export interface WriteResult {
  diff: string;
  mode: 'overwrite' | 'replace';
  oldTotalLines: number;
  newTotalLines: number;
  contentBytes: number;
}

let warnedFallback = false;
function noticeFallback(): void {
  if (warnedFallback) return;
  warnedFallback = true;
  log.warn('dsh fs seam unavailable — file IO on the direct node:fs path');
}

/** Unified "git-style" patch for tool results, keyed by a cwd-relative path. */
export function buildGitDiff(absPath: string, oldContent: string, newContent: string): string {
  const relPath = relative(process.cwd(), absPath).replace(/\\/g, '/');
  const patch = structuredPatch(`a/${relPath}`, `b/${relPath}`, oldContent, newContent);
  (patch as any).isGit = true;
  return formatPatch(patch);
}

function oversizeError(path: string, size: number): string {
  return (
    `Error: ${path} is too large (${size} bytes > ${MAX_OUTPUT_SIZE} byte cap). ` +
    `Use offset and limit parameters to read specific portions, or search for specific content instead.`
  );
}

/** Binary files rejected with a size message (a 50MB ZIP would otherwise land
 *  in context as replacement chars); non-UTF-8 text falls back to GBK. */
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

/** Shared read tail: line windowing and the post-read token cap, applied to
 *  the decoded text whichever read path produced it. */
async function finishRead(
  path: string,
  text: string,
  opts: ReadOptions | undefined
): Promise<string | ReadLinesResult> {
  if (opts?.startLine !== undefined) {
    const all = text.split('\n');
    if (all.length > 0 && all[all.length - 1] === '') all.pop();
    const end = opts.lines ? opts.startLine + opts.lines : all.length;
    return { lines: all.slice(opts.startLine, end), hasMore: end < all.length, totalLines: all.length };
  }
  // Post-read token cap (4 chars ≈ 1 token is the rough estimate; the BPE
  // counter used by the LLM call is closer, so it wins).
  const maxTokens = resolveMaxTokens(opts?.tokens);
  const tokCount = await import('@lucky/session-core').then((m) => m.countTokens(text));
  if (tokCount > maxTokens) {
    return (
      `Error: File content (${tokCount} tokens) exceeds maximum allowed tokens (${maxTokens}). ` +
      `Use offset and limit parameters to read specific portions of the file, or search for specific content instead of reading the whole file.`
    );
  }
  return text;
}

/** Read file: full text or line range, with the two-tier cap. The stat doubles
 *  as the read-window guard; the observed version authorizes this session's
 *  next guarded write. */
export async function readFile(path: string, sessionId: string, opts?: ReadOptions): Promise<string | ReadLinesResult> {
  const rp = resolve(path);
  if (hasFsSeam()) {
    try {
      const probe = await seamStat(sessionId, path, { cwd: opts?.cwd, signal: opts?.signal });
      if (!probe || probe.info.type !== 'file') return `Not found: ${path}`;
      if ((probe.info.size ?? 0) > MAX_OUTPUT_SIZE) return oversizeError(path, probe.info.size ?? 0);
      const { bytes } = await seamReadBytesAt(sessionId, probe.target, probe.info.version, MAX_OUTPUT_SIZE, opts);
      const decoded = await decodeRead(path, Buffer.from(bytes));
      if (typeof decoded === 'object') return decoded.error;
      return await finishRead(path, decoded, opts);
    } catch (e) {
      const code = seamErrorCode(e);
      if (code === 'FS_NOT_FOUND' || code === 'FS_NOT_REGULAR_FILE') return `Not found: ${path}`;
      if (code === 'FS_TOO_LARGE') return oversizeError(path, MAX_OUTPUT_SIZE);
      return `Error: cannot read ${path}: ${(e as Error)?.message ?? String(e)}`;
    }
  }
  noticeFallback();
  try {
    const st = await stat(rp);
    if (st.size > MAX_OUTPUT_SIZE) return oversizeError(path, st.size);
    const decoded = await decodeRead(path, await nodeReadFile(rp));
    if (typeof decoded === 'object') return decoded.error;
    return await finishRead(path, decoded, opts);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT'
      ? `Not found: ${path}`
      : `Error: cannot read ${path}: ${(e as Error)?.message ?? String(e)}`;
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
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

/** Replace [startLine, startLine + lines) with `content`, appending the file's
 *  line terminator when the insert would glue onto the next kept line. */
function applyLineEdit(text: string, startLine: number, lines: number, content: string): string {
  const start = lineOffset(text, startLine);
  const end = lineOffset(text, startLine + lines);
  const tail = text.slice(end);
  const term = text.includes('\r\n') ? '\r\n' : '\n';
  const needsSep = !content.endsWith('\n') && tail.length > 0;
  return text.slice(0, start) + (needsSep ? content + term : content) + tail;
}

/** CC-visible line count: a trailing newline does not start a new line. */
export function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/** Map a seam write failure to a model-actionable message: the observation
 *  policy's two guard codes carry the remedy, a sandbox denial names the fence. */
function writeError(path: string, e: unknown): Error {
  const code = seamErrorCode(e);
  const message = (e as Error)?.message ?? String(e);
  if (code === 'FS_NOT_OBSERVED') {
    return new Error(`Error: cannot write "${path}" without reading it first — read the file, then retry.`);
  }
  if (code === 'FS_STALE_VERSION') {
    return new Error(`Error: "${path}" changed since it was read — re-read the file, then retry.`);
  }
  if (code === 'FS_SANDBOX_DENIED') {
    return new Error(
      `Error: file write denied by the sandbox (workspace-write allows the session workspace and platform temp areas): ${path}`
    );
  }
  return new Error(`Error: cannot write ${path}: ${message}`);
}

/** Write content — full overwrite or line-range replace (lines=0 = pure
 *  insert), CRLF-normalised on line-edit of a CRLF file so the diff doesn't
 *  show every line changed. Full overwrite goes through the seam when the host
 *  is up (write-intent guard + atomic publish + observation record); the
 *  seam-less path writes directly. Returns the unified diff for display. */
export async function writeFile(
  path: string,
  content: string,
  sessionId: string,
  opts?: WriteOptions
): Promise<WriteResult> {
  const rp = resolve(path);

  if (opts?.startLine === undefined && hasFsSeam()) {
    try {
      const outcome = await seamWrite(sessionId, path, content, {
        cwd: opts?.cwd,
        signal: opts?.signal,
        widerMode: opts?.widerMode,
      });
      const before = outcome.before ?? '';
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
    // Catches stale/guessed line counts from prior edits; pure inserts skip it.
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
    await nodeWriteFile(rp, finalContent, 'utf-8');
    mode = 'replace';
  } else {
    await nodeWriteFile(rp, content);
    finalContent = content;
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

/** Owner placeholder for seam calls with no session in scope. */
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
