/** Session lifecycle: create / read / list / delete / reset / set-model.
 *  A facade over the dsh session log — the log is the only metadata store.
 *  id/createdAt/cwd live in the log header, the display title in native
 *  `session/title` events, the model binding in `request/header`
 *  EpochHeaders, and the persona binding in config.json's `personas` map.
 *  No custom log event types are used — dsh's persistence refuses unknown
 *  types on cold reads (its event catalog is closed to out-of-repo plugins). */
import { join, resolve } from 'path';
import { homedir } from 'os';
import { access } from 'fs/promises';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
// The ambient `ctx.sessionPersistence` typing rides this module's cordis merge.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- type-only, load-bearing for the cordis merge
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence';
import type { SessionConfig } from './types.js';
import { SessionConfigSchema } from './types.js';
import { invalidate } from '@/services/bootstrap/cache.js';
import { dispatch, EVENTS } from '@/services/bootstrap/events.js';
import { loadConfig, writeConfig, reloadConfig, getLuckyDir } from '@/config/index.js';
import { dshSessionLog, dshLogVersion, invalidateDshReads } from '@/dsh/read.js';
import logger from '@/utils/logger.js';

const log = logger('session-config');

/** One session-log metadata fold: the fields getSession resolves. */
interface MetaFold {
  title?: string;
  /** Time of the last title event — the migration's row-vs-log freshness test. */
  titleTime?: number;
  /** Last request/header EpochHeader config (the session's model + effort binding). */
  header?: { provider: string; model: string; reasoningEffort?: string; time: number };
}

/** Fold the metadata-relevant markers out of one session log: last-wins
 *  title event, last request/header EpochHeader. */
function foldDshMeta(events: readonly SessionEvent[]): MetaFold {
  const fold: MetaFold = {};
  for (const ev of events as ReadonlyArray<{ type: string; time: number; data?: any }>) {
    if (ev.type === 'session/title' && typeof ev.data?.title === 'string') {
      fold.title = ev.data.title;
      fold.titleTime = ev.time;
    } else if (ev.type === 'request/header' && ev.data?.header?.config) {
      const cfg = ev.data.header.config;
      if (typeof cfg?.provider === 'string' && typeof cfg?.model === 'string') {
        fold.header = {
          provider: cfg.provider,
          model: cfg.model,
          ...(typeof cfg.reasoningEffort === 'string' && cfg.reasoningEffort !== ''
            ? { reasoningEffort: cfg.reasoningEffort }
            : {}),
          time: ev.time,
        };
      }
    }
  }
  return fold;
}

/** Reconstruct a lucky model id from a header pair (the inverse of the split
 *  events.ts logs): `provider/model`, except the `lucky` placeholder. */
function modelIdOf(header: { provider: string; model: string }): string {
  return header.provider === 'lucky' ? header.model : `${header.provider}/${header.model}`;
}

/** Split a lucky model id into the provider/model pair the log stores.
 *  Mirrors events.ts provenance resolution: the providers registry resolves
 *  the provider when it knows the id, else the id's own prefix (`lucky` only
 *  for bare ids — those round-trip back unchanged). */
export async function splitModelId(modelId: string): Promise<{ provider: string; model: string }> {
  let provider: string | undefined;
  try {
    const { getEffectiveModelConfig } = await import('@/services/providers/providers.js');
    provider = getEffectiveModelConfig(modelId)?.provider;
  } catch {
    /* providers registry cold — prefix fallback below */
  }
  const idx = modelId.lastIndexOf('/');
  const bare = idx !== -1 ? modelId.slice(idx + 1) : modelId;
  return { provider: provider ?? (idx !== -1 ? modelId.slice(0, idx) : 'lucky'), model: bare };
}

/** The session's explicit effort level folded from the log's request/header
 *  binding (undefined = follow the model's own default). */
function effortOf(fold: MetaFold): string | undefined {
  return fold.header?.reasoningEffort;
}

/** Build a SessionConfig from one dsh log observation: title/model/effort
 *  fold from the log's native records, cwd from the log header. The persona
 *  binding is config.json's (getSessionPersona). */
async function configFromLog(
  id: string,
  log: { header: { id: string; createdAt: number; cwd?: string }; events: SessionEvent[] }
): Promise<SessionConfig> {
  const { header, events } = log;
  const fold = foldDshMeta(events);
  const model = fold.header ? modelIdOf(fold.header) : '';
  const effort = effortOf(fold);
  const cwd = header.cwd;
  const lastEventTime = events.length > 0 ? events[events.length - 1]?.time : undefined;
  const meta = readMeta(id);
  return SessionConfigSchema.parse({
    id,
    ...(cwd !== undefined ? { cwd } : {}),
    model,
    ...(effort !== undefined ? { effort } : {}),
    createdAt: header.createdAt,
    updatedAt: lastEventTime || header.createdAt,
    ...(fold.title !== undefined ? { title: fold.title } : {}),
    ...(Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined)) as Record<string, unknown>),
  });
}

/** Conversation-list UI state (pin/order/group/type/cli) — the fields the
 *  log cannot carry live in config.json's `sessionMeta` map, the same
 *  single-source pattern as the persona binding. */
const META_KEYS = ['customTitle', 'pinned', 'pinOrder', 'sortOrder', 'type', 'cli', 'group'] as const;
type MetaKey = (typeof META_KEYS)[number];

function readMeta(id: string): Partial<Record<MetaKey, unknown>> {
  return loadConfig().sessionMeta?.[id] ?? {};
}

function writeMeta(id: string, patch: Partial<Record<MetaKey, unknown>>): void {
  const cfg = loadConfig();
  writeConfig({
    ...cfg,
    sessionMeta: { ...(cfg.sessionMeta ?? {}), [id]: { ...(cfg.sessionMeta?.[id] ?? {}), ...patch } },
  });
  reloadConfig();
}

/** Per-session config fold memo keyed on the log's change signal (live twin
 *  event count, else the persistence revision) — repeated reads (engine turn
 *  entry, route polls) refold only when the session's log moved. */
const metaMemo = new Map<string, { ver: number | string; config: SessionConfig }>();

/** Whether the dsh workspace registry archived `id` (dsh-deleted — hidden
 *  from every lucky read, matching the deleted-session semantics of the
 *  legacy dir removal). False when the host is down. */
export async function isArchived(id: string): Promise<boolean> {
  try {
    const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
    if (!isDshHostReady()) return false;
    const ctx = await getDshContext();
    const archived = (ctx.get('workspaceRegistry') as { archivedSessionIds?: readonly string[] } | undefined)
      ?.archivedSessionIds;
    return archived?.includes(id as never) ?? false;
  } catch {
    return false;
  }
}

/** Resolve a session's config: dsh log first (host up + log exists), then
 *  the legacy row (pre-migration). Null when neither knows the id — or when
 *  the session was deleted (dsh-archived). */
export async function getSession(id: string): Promise<{ config: SessionConfig } | null> {
  try {
    if (await isArchived(id)) return null;
    const version = await dshLogVersion(id);
    const cached = version !== null ? metaMemo.get(id) : undefined;
    if (cached && cached.ver === version) return { config: cached.config };
    const log = await dshSessionLog(id);
    if (!log) return null;
    const config = await configFromLog(id, log);
    if (version !== null) metaMemo.set(id, { ver: version, config });
    return { config };
  } catch (e) {
    log.debug({ err: (e as Error)?.message, id }, 'getSession failed');
    return null;
  }
}

/** Ensure the session's native dsh agent exists (restore an existing log,
 *  else create) and return its live session. Null when the host is down or
 *  the agent cannot be established. */
async function ensureTwin(sid: string, cwd?: string): Promise<unknown | null> {
  const { ensureDshAgent } = await import('@/dsh/loop.js');
  const agent = await ensureDshAgent(sid, { cwd });
  return agent?.session ?? null;
}

/** Append one event to the twin's log. */
function appendEvent(session: unknown, type: string, data: unknown): void {
  const append = (session as unknown as { append(t: string, d: unknown): unknown }).append.bind(session);
  append(type, data);
}

/** Append a request/header binding record — the dsh-native home for the
 *  session's model/effort. reason mirrors events.ts: 'initial' on a header-
 *  less log, 'change' over an existing one. */
function appendBinding(
  twin: unknown,
  header: { provider: string; model: string; reasoningEffort?: string },
  hasHeader: boolean
): void {
  appendEvent(twin, 'request/header', {
    header: { config: header },
    reason: hasHeader ? 'change' : 'initial',
  });
}

/** Flush the twin's buffered events to durable storage — awaited so API
 *  responses see the write landed. */
async function flushTwin(sid: string, session: unknown): Promise<void> {
  try {
    const { getDshContext } = await import('@/dsh/host.js');
    const ctx = await getDshContext();
    await ctx.sessions.flush(session as never);
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sid }, 'dsh twin flush failed');
  }
}

/** Persist one config change: the model binding lands as a request/header
 *  record on the session's log (when it differs from the log fold). A re-set
 *  of the same binding is a no-op success. */
export async function storeConfig(sessionId: string, config: SessionConfig): Promise<boolean> {
  const twin = await ensureTwin(sessionId, config.cwd);
  const events =
    (twin as { snapshotEvents?: () => readonly SessionEvent[] } | null | undefined)?.snapshotEvents?.() ?? [];
  const fold = twin ? foldDshMeta(events) : undefined;
  let appended = false;
  if (twin) {
    const binding = await buildBinding(fold?.header, config.model);
    if (binding) {
      appendBinding(twin, binding, fold?.header !== undefined);
      appended = true;
    }
  }
  if (appended) {
    invalidateCacheFor(sessionId);
    await flushTwin(sessionId, twin);
    return true;
  }
  return twin !== null;
}

/** The binding record a config implies, when it differs from the log fold:
 *  one request/header row naming the model. Undefined when the config
 *  restates the fold (nothing to log) or names no model. A bare config
 *  model resolves through the providers registry like events.ts does. */
async function buildBinding(
  header: MetaFold['header'],
  model: string
): Promise<{ provider: string; model: string } | undefined> {
  if (typeof model !== 'string' || model === '') return undefined;
  const currentModel = header ? modelIdOf(header) : '';
  if (currentModel === model) return undefined;
  return splitModelId(model);
}

/** Idempotent: a re-create returns the existing config without clobbering createdAt. */
export async function createSession(
  sessionId: string,
  persona?: string,
  model?: string,
  cwd?: string
): Promise<SessionConfig> {
  const existing = await getSession(sessionId);
  if (existing) {
    invalidateCacheFor(existing.config.id);
    return existing.config;
  }
  const sid = sessionId || crypto.randomUUID();
  const now = Date.now();
  const resolvedCwd = cwd ? await resolveSessionCwd(cwd) : undefined;
  const config = SessionConfigSchema.parse({
    id: sid,
    persona: persona || 'lucky',
    // Empty = follow the global default (config.defaults.model.primary) via
    // resolveModelId. Only pin a concrete model when the caller explicitly
    // chose one, so switching the default in Providers takes effect at once.
    model: model || '',
    // Hermes `session_cwd` / CC `cwd` parity: an explicitly provided (and
    // existing) working directory is pinned on the session — it becomes the
    // log header's cwd (the dsh workspace grouping). Omitted → the field
    // stays absent and tools fall back to process.cwd().
    ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
    createdAt: now,
    updatedAt: now,
  });
  // Best-effort: when the host is down the row stays ephemeral (no legacy
  // store is written for new sessions) — the engine still turns, and the
  // twin + log form on the first host-up entry.
  await storeConfig(sid, config);
  // An explicit create-time persona binds through config.json's personas map
  // (the log cannot carry it — without this the binding would evaporate with
  // the in-memory row above). Unknown ids stay unbound (default persona)
  // rather than being persisted.
  if (persona) {
    try {
      await access(join(getLuckyDir(), 'characters', persona, 'persona.json'));
      const cfg = loadConfig();
      writeConfig({ ...cfg, personas: { ...(cfg.personas ?? {}), [sid]: persona } });
      reloadConfig();
    } catch {
      /* unknown persona id — leave the session unbound */
    }
  }
  return config;
}

/** Pin a session's working directory. The log header is immutable (it owns
 *  the dsh workspace grouping), so a re-pin mirrors onto the legacy row
 *  while one exists; a session whose header carries a different cwd can only
 *  be re-homed by creating a new session (dsh-native). Returns false for an
 *  unknown session or a non-existent directory. */
export async function setSessionCwd(sessionId: string, cwd: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  const resolved = await resolveSessionCwd(cwd);
  if (!resolved) return false;
  // The log header owns cwd (the dsh workspace grouping); a re-pin can only
  // restate the creation binding — same value = the no-op the chat path
  // sends every message.
  return s.config.cwd === resolved;
}

/** Read the session's pinned working directory, or undefined when the session
 *  has none (tools then fall back to process.cwd()). */
export async function getSessionCwd(sessionId: string): Promise<string | undefined> {
  const s = await getSession(sessionId);
  return s?.config.cwd;
}

/** Unpin a session's working directory — the header is immutable, so this
 *  only reports whether the session has no pin. */
export async function clearSessionCwd(sessionId: string): Promise<boolean> {
  const s = await getSession(sessionId);
  return s ? s.config.cwd === undefined : false;
}

/** Resolve a user-supplied cwd to an absolute, existing directory — `~`
 *  expanded, invalid/missing dirs rejected. Returns undefined when unusable. */
export async function resolveSessionCwd(input: string): Promise<string | undefined> {
  const expanded = input.startsWith('~') ? join(homedir(), input.slice(1)) : input;
  const abs = resolve(expanded);
  try {
    await access(abs);
    return abs;
  } catch {
    return undefined;
  }
}

/** Set the session's display title. A concrete title goes through dsh's
 *  native rename (user-source event — pins the title, normalized); null
 *  clears it back to the derived fallback via the native unpin/refresh.
 *  Returns false for an unknown session or a host-down write. */
export async function setSessionTitle(sessionId: string, title: string | null): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  const twin = await ensureTwin(sessionId, s.config.cwd);
  if (!twin) return false;
  try {
    const { getDshContext } = await import('@/dsh/host.js');
    const ctx = await getDshContext();
    const titleService = ctx.get('sessionTitle') as
      { rename(session: unknown, title: string): unknown; refresh(session: unknown): Promise<unknown> } | undefined;
    if (titleService) {
      if (title === null || title === '') await titleService.refresh(twin);
      else titleService.rename(twin, title);
    } else if (title !== null && title !== '') {
      appendEvent(twin, 'session/title', { title, messageSeqs: [], source: { kind: 'user' } });
    }
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sessionId }, 'dsh title write failed');
  }
  invalidateCacheFor(sessionId);
  await flushTwin(sessionId, twin);
  return true;
}

/** Set the per-session model. Persists + invalidates the cached stats
 *  snapshot so the next computeSessionStats() reads the new model. Returns
 *  false if the session id is unknown or nothing could be persisted. The new
 *  model takes effect on the NEXT invoke (the in-flight LLM call, if any,
 *  finishes with the old model); the request/header EpochHeader records it,
 *  so the session keeps the model across restarts (dsh-native). An empty
 *  modelId re-binds the current global default — the log is append-only, so
 *  "no binding" isn't representable once one exists. */
export async function setSessionModel(sessionId: string, modelId: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  const target = modelId || loadConfig().defaults?.model?.primary || '';
  const ok = await storeConfig(sessionId, { ...s.config, model: target });
  if (ok) dispatch(EVENTS.SESSION_META_CHANGED, { sessionId });
  return ok;
}

/** Resolve the adapter-supported effort id against the session's bound route
 *  — dsh's own validation (resolveCallConfig, the same seam selectModel uses).
 *  The id must be one of the model's dsh effort ids; undefined = unsupported
 *  (keep the model default rather than break turns). */
async function resolveEffortId(route: { provider: string; model: string }, level: string): Promise<string | undefined> {
  const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
  if (!isDshHostReady()) return undefined;
  const { ReasoningEffortId } = await import('@deepseek-ai/dsh-llm');
  const ctx = await getDshContext();
  const llm = (
    ctx as unknown as {
      llm?: {
        resolveCallConfig(c: {
          provider: string;
          model: string;
          reasoningEffort?: unknown;
        }): Promise<{ reasoningEffort?: string }>;
      };
    }
  ).llm;
  if (!llm) return undefined;
  try {
    const resolved = await llm.resolveCallConfig({ ...route, reasoningEffort: ReasoningEffortId(level) });
    return resolved.reasoningEffort ?? level;
  } catch {
    return undefined;
  }
}

/** Set the per-session reasoning effort. The choice lands as a request/header
 *  binding row on the session's log — the dsh-native record the loop folds
 *  into every call (the same write dsh's selectModel performs). "auto" appends
 *  a row without reasoningEffort so the model default applies again. Returns
 *  false for an unknown session or a level the bound model does not support. */
export async function setSessionEffort(sessionId: string, effort: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  const twin = await ensureTwin(sessionId, s.config.cwd);
  if (!twin) return false;
  const events = (twin as { snapshotEvents?: () => readonly SessionEvent[] } | null)?.snapshotEvents?.() ?? [];
  const fold = foldDshMeta(events);
  const route = fold.header ?? (s.config.model ? await splitModelId(s.config.model) : undefined);
  if (!route) return false;
  const binding = {
    provider: route.provider,
    model: route.model,
    ...(effort === 'auto' ? {} : { reasoningEffort: await resolveEffortId(route, effort) }),
  };
  if (effort !== 'auto' && !binding.reasoningEffort) return false;
  appendBinding(twin, binding, fold.header !== undefined);
  invalidateCacheFor(sessionId);
  await flushTwin(sessionId, twin);
  dispatch(EVENTS.SESSION_META_CHANGED, { sessionId });
  return true;
}

/** Merge a partial update into the session's metadata. Model changes land as
 *  binding records on the log; log-unrepresentable fields (pin/order/group/
 *  type/cli and the persona binding) go to their config.json maps. Returns
 *  false when the session id is unknown. */
export async function patchSession(sessionId: string, patch: Partial<SessionConfig>): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  const meta: Partial<Record<MetaKey, unknown>> = {};
  for (const k of META_KEYS) {
    const v = (patch as Record<string, unknown>)[k];
    if (v !== undefined) meta[k] = v;
  }
  if (Object.keys(meta).length > 0) writeMeta(sessionId, meta);
  if (patch.persona !== undefined) {
    const cfg = loadConfig();
    writeConfig({ ...cfg, personas: { ...(cfg.personas ?? {}), [sessionId]: patch.persona } });
    reloadConfig();
  }
  const next: SessionConfig = { ...s.config, ...patch, updatedAt: Date.now() };
  return storeConfig(sessionId, next);
}

/** Every session a user can list: persisted headers minus the two kinds dsh's
 *  own sidebar rule never shows — archived (dsh-deleted) sessions, and subagent
 *  children, which live under their parent's catalog rather than as top-level
 *  rows. Each config is folded from the session's log. */
export async function listSessions(): Promise<SessionConfig[]> {
  const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
  const rows = new Map<string, SessionConfig>();
  if (isDshHostReady()) {
    try {
      const ctx = await getDshContext();
      const archived = new Set(
        ((ctx.get('workspaceRegistry') as { archivedSessionIds?: readonly string[] } | undefined)?.archivedSessionIds ??
          []) as readonly string[]
      );
      const listed = new Set<string>();
      for (const { header } of await ctx.sessionPersistence.list()) {
        listed.add(header.id);
        if (archived.has(header.id) || header.origin === 'subagent') continue;
        const cached = metaMemo.get(header.id);
        const version = await dshLogVersion(header.id);
        if (cached && version !== null && cached.ver === version) {
          rows.set(header.id, cached.config);
          continue;
        }
        const log = await dshSessionLog(header.id);
        const config = log
          ? await configFromLog(header.id, log)
          : SessionConfigSchema.parse({
              id: header.id,
              model: '',
              ...(header.cwd !== undefined ? { cwd: header.cwd } : {}),
              createdAt: header.createdAt,
              updatedAt: header.createdAt,
            });
        rows.set(header.id, config);
        if (version !== null) metaMemo.set(header.id, { ver: version, config });
      }
      for (const sid of [...metaMemo.keys()]) {
        if (!listed.has(sid)) metaMemo.delete(sid);
      }
    } catch (e) {
      log.debug({ err: (e as Error)?.message }, 'dsh session listing failed');
    }
  }
  return [...rows.values()];
}

export async function getOrCreateSession(id: string): Promise<SessionConfig> {
  return (await getSession(id))?.config || (await createSession(id));
}

/** The call sites that reach {@link deleteSession} — the archive is not
 *  otherwise observable (the registry write leaves no lucky-side trace), so a
 *  stranded archive can only be attributed by the tag its caller passes. */
type SessionDeleteCaller = 'api:sessions' | 'api:agent' | 'gateway:reset';

/** Unbind every gateway instance pointed at this session — a binding that
 *  outlives its session would drive a log that no longer exists (the next
 *  inbound message would resurrect it). The document is the gateway plugin's,
 *  so the clear rides its own service face — the same one the console route
 *  uses. Best-effort: the delete already happened. */
async function clearGatewayBindings(sessionId: string): Promise<void> {
  try {
    const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
    if (!isDshHostReady()) return;
    const ctx = await getDshContext();
    const gw = ctx.get('luckyGateway') as
      | {
          config(): Promise<{ platforms?: Record<string, { sessionId?: string }> }>;
          setSessionBinding(instanceId: string, sessionId: string | null): Promise<unknown>;
        }
      | undefined;
    if (!gw) return;
    const platforms = (await gw.config())?.platforms ?? {};
    for (const [instanceId, p] of Object.entries(platforms)) {
      if (p?.sessionId === sessionId) {
        await gw.setSessionBinding(instanceId, null);
        log.info({ sessionId, instanceId }, 'gateway binding cleared — its session was deleted');
      }
    }
  } catch (e) {
    log.warn({ sessionId, err: (e as Error)?.message }, 'gateway binding clear failed');
  }
}

/** Delete one session. The archive is the load-bearing step (dsh's delete is a
 *  one-way workspace archive no surface reports), so it logs its outcome with
 *  the caller tag; the teardown below stays best-effort and silent. */
export async function deleteSession(id: string, caller: SessionDeleteCaller): Promise<boolean> {
  try {
    // dsh-native delete parity FIRST: the web sidebar's remove IS a workspace
    // archive — hide the twin from every dsh surface (durable in the
    // registry's storage) before tearing the live twin down. Without this a
    // deleted lucky session resurrects in the dsh sidebar on the next boot.
    try {
      const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
      if (isDshHostReady()) {
        const ctx = (await getDshContext()) as {
          workspaceRegistry?: {
            archivedSessionIds?: readonly string[];
            archiveSession(sid: string): Promise<void>;
          };
        };
        const registry = ctx.workspaceRegistry;
        const alreadyArchived = registry?.archivedSessionIds?.includes(id) ?? false;
        await registry?.archiveSession(id);
        log.info(
          { sessionId: id, caller, registryMounted: registry !== undefined, alreadyArchived },
          'session archived'
        );
      } else {
        log.warn({ sessionId: id, caller }, 'session archive skipped: dsh host down');
      }
    } catch (e) {
      log.warn({ sessionId: id, caller, err: (e as Error)?.message }, 'session archive failed');
    }
    // Drop the dsh twin (agent registry + live session entry) so the
    // dsh UI stops listing a session whose lucky store is about to vanish.
    try {
      const { disposeDshTwin } = await import('@/dsh/loop.js');
      disposeDshTwin(id);
    } catch {
      /* dsh host down — nothing to tear down */
    }
    // Drop the config.json bindings (persona + list UI state) so a recreated
    // id does not inherit them.
    try {
      const cfg = loadConfig();
      const { [id]: _p, ...personas } = cfg.personas ?? {};
      const { [id]: _m, ...meta } = cfg.sessionMeta ?? {};
      void _p;
      void _m;
      if (cfg.personas?.[id] || cfg.sessionMeta?.[id]) {
        writeConfig({ ...cfg, personas, sessionMeta: meta });
        reloadConfig();
      }
    } catch {
      /* config write is best-effort — the row is going away anyway */
    }
    invalidateCacheFor(id);
    await clearGatewayBindings(id);
    // The one delete no dsh event covers: dsh announces `session/disposed` only
    // for a session leaving its LIVE store, and a persisted conversation with no
    // live twin (the ordinary case for an old one) is archived silently. A
    // delete that DID dispose a twin announces twice — consumers re-read a
    // cached list, so the repeat is idempotent.
    dispatch(EVENTS.SESSION_REMOVED);
    return true;
  } catch {
    return false;
  }
}

/** Reset a session; the session row is kept so it reappears. The transcript
 *  is the dsh log now — /clear re-drives turns on the same log until the
 *  dsh-native clear lands, so only caches are dropped here. The shared
 *  history.jsonl is intentionally left intact (audit log, not state). */
export async function resetSession(id: string): Promise<boolean> {
  const session = await getSession(id);
  if (!session) return false;
  invalidateCacheFor(id);
  return true;
}

/** Drop every per-session cache key so the next reader re-reads the store
 *  (called by delete/reset/removeMessage). */
export function invalidateCacheFor(id: string): void {
  invalidate(`full:${id}`);
  invalidate(`hist:${id}`);
  invalidate(`stats:${id}:h`);
  invalidate(`stats:${id}:n`);
  invalidate(`archive:${id}:i`);
  invalidate(`archive:${id}:n`);
  metaMemo.delete(id);
  invalidateDshReads(id);
}
