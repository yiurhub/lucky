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
import type { Context } from '@deepseek-ai/cordis';
import { getDshContext, isDshHostReady } from './host.js';
import { getDshSession } from './loop.js';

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
export async function seamWrite(sid: string, path: string, content: string, opts?: SeamOpts): Promise<SeamWriteOutcome> {
  const { fs, events } = await seamCtx();
  const target = await fs.resolve(path, { cwd: opts?.cwd, signal: opts?.signal });
  const intent = (await events.waterfall('fs/write-intent', target, actorFor(sid), () => undefined)) as
    | { kind: 'createIfAbsent' }
    | { kind: 'replaceIfVersion'; version: string }
    | undefined;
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
    | { version: string }
    | undefined;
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
