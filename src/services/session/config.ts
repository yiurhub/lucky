/** Session lifecycle: create / read / list / delete / reset / set-model.
 *  A facade over the dsh session log — the log is the metadata store (D2).
 *  id/createdAt/cwd live in the log header, the display title in native
 *  `session/title` events, and the model/effort binding in `request/header`
 *  EpochHeaders — the model the session runs is its last logged request
 *  header (dsh-native). The legacy session.json row is the pre-migration
 *  overlay: while a row exists it fills the fields the log cannot carry
 *  (persona / chrome / turn markers) and mirrors writes (a cwd re-pin, a
 *  host-down model set); migrate-sessions absorbs the log-representable
 *  state and deletes the dirs. No custom log event types are used — dsh's
 *  persistence refuses unknown types on cold reads (its event catalog is
 *  closed to out-of-repo plugins). Best-effort throughout — writes return
 *  false when nothing could be persisted, so a boot failure never throws
 *  into the chat path. */
import { join, resolve } from 'path';
import { homedir } from 'os';
import { readFile, readdir, writeFile, rm, access } from 'fs/promises';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { SessionConfig } from './types.js';
import { SessionConfigSchema } from './types.js';
import { invalidate } from '@/services/bootstrap/cache.js';
import { getLuckyDir } from '@/config/index.js';
import { dshSessionLog, dshLogVersion, invalidateDshReads } from '@/dsh/read.js';
import logger from '@/utils/logger.js';

const log = logger('session-config');

export const SESSIONS_DIR = join(getLuckyDir(), 'sessions');
export const sessionDir = (id: string) => join(SESSIONS_DIR, id);
export const configFile = (id: string) => join(sessionDir(id), 'session.json');

/** Non-default effort levels (defaults never need a binding record). */
const EXPLICIT_EFFORTS = ['low', 'medium', 'high'] as const;

/** One session-log metadata fold: the fields getSession resolves. */
interface MetaFold {
  title?: string;
  /** Time of the last title event — the migration's row-vs-log freshness test. */
  titleTime?: number;
  /** Last request/header EpochHeader config (the session's model binding). */
  header?: { provider: string; model: string; time: number };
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
        fold.header = { provider: cfg.provider, model: cfg.model, time: ev.time };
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
async function splitModelId(modelId: string): Promise<{ provider: string; model: string }> {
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

/** The session's dsh-side effort level (the @lucky/dsh-effort domain),
 *  undefined when the host is down / the plugin is absent / no level stored. */
async function dshEffortFor(sid: string): Promise<string | undefined> {
  try {
    const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
    if (!isDshHostReady()) return undefined;
    const ctx = await getDshContext();
    const svc = ctx.get('luckyEffort') as { get(sid: string): Promise<string | undefined> } | undefined;
    return (await svc?.get(sid)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Persist an explicit effort level on the dsh side (migration tail). */
async function writeDshEffort(sid: string, level: string): Promise<void> {
  try {
    const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
    if (!isDshHostReady()) return;
    const ctx = await getDshContext();
    const svc = ctx.get('luckyEffort') as
      | { get(sid: string): Promise<string | undefined>; set(sid: string, level: string): Promise<void> }
      | undefined;
    if (svc && !(await svc.get(sid))) await svc.set(sid, level);
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sid }, 'dsh effort absorb failed');
  }
}

/** Read one legacy session.json row (unparsed failures → null). */
async function readLegacy(id: string): Promise<SessionConfig | null> {
  try {
    const raw = await readFile(configFile(id), 'utf-8');
    return SessionConfigSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Build a SessionConfig from one dsh log observation. Title/model/effort
 *  fold from the log's native records; a legacy row (pre-migration) overlays
 *  the fields the log cannot carry (persona / chrome / markers) and its cwd
 *  (a re-pin made after the immutable header was written). */
async function configFromLog(
  id: string,
  log: { header: { id: string; createdAt: number; cwd?: string }; events: SessionEvent[] }
): Promise<SessionConfig> {
  const { header, events } = log;
  const fold = foldDshMeta(events);
  const row = await readLegacy(id);
  const rowUpdatedAt = row?.updatedAt;
  // Row-first for cwd/persona/chrome/markers; title follows the row-newer
  // rule (a host-down rename predates the log); model/effort fall back to
  // the EpochHeader fold when the row has no explicit binding.
  const rawTitle =
    row?.title && (!fold.titleTime || (rowUpdatedAt ?? 0) > fold.titleTime) ? row.title : fold.title;
  const model =
    typeof row?.model === 'string' && row.model ? row.model : fold.header ? modelIdOf(fold.header) : '';
  // Effort belongs to the dsh luckyEffort service (A5) — the row overlay
  // covers the pre-migration legacy engine; the domain serves the dsh loop.
  const effort = typeof row?.effort === 'string' ? row.effort : await dshEffortFor(id);
  const cwd = typeof row?.cwd === 'string' ? row.cwd : header.cwd;
  const lastEventTime = events.length > 0 ? events[events.length - 1]?.time : undefined;
  const updatedAt = Math.max(lastEventTime ?? 0, rowUpdatedAt ?? 0) || header.createdAt;
  return SessionConfigSchema.parse({
    ...(row ?? {}),
    id,
    ...(cwd !== undefined ? { cwd } : {}),
    model,
    ...(effort !== undefined ? { effort } : {}),
    createdAt: header.createdAt,
    updatedAt,
    ...(rawTitle !== undefined ? { title: rawTitle } : {}),
  });
}

/** Per-session config fold memo keyed on the log's change signal (live twin
 *  event count, else the persistence revision) — repeated reads (engine turn
 *  entry, route polls) refold only when the session's log moved. */
const metaMemo = new Map<string, { ver: number | string; config: SessionConfig }>();

/** Whether the dsh workspace registry archived `id` (dsh-deleted — hidden
 *  from every lucky read, matching the deleted-session semantics of the
 *  legacy dir removal). False when the host is down. */
async function isArchived(id: string): Promise<boolean> {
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
    if (log) {
      const config = await configFromLog(id, log);
      if (version !== null) metaMemo.set(id, { ver: version, config });
      return { config };
    }
    const legacy = await readLegacy(id);
    return legacy ? { config: legacy } : null;
  } catch (e) {
    log.debug({ err: (e as Error)?.message, id }, 'getSession failed');
    return null;
  }
}

/** The legacy row this session still owns (read-only source for migration —
 *  the facade reads rows through getSession). */
export async function readLegacyRow(id: string): Promise<SessionConfig | null> {
  return readLegacy(id);
}

/** Whether a legacy row exists for `sid` (the pre-migration mirror target). */
async function hasLegacyRow(sid: string): Promise<boolean> {
  try {
    await access(configFile(sid));
    return true;
  } catch {
    return false;
  }
}

/** Write the full config to the legacy row — the pre-migration mirror for
 *  fields the log cannot carry (persona / chrome / turn markers) and for
 *  host-down writes. Creates the dir only for existing rows (never for new
 *  sessions — new sessions are dsh-log sessions). */
async function writeLegacyRow(id: string, config: SessionConfig): Promise<void> {
  if (!(await hasLegacyRow(id))) return;
  await writeFile(configFile(id), JSON.stringify(config, null, 2));
}

/** Ensure the session's live dsh twin exists (restore an existing log, else
 *  create — seeding a legacy checkpoint when one is left) and return it.
 *  Null when the host is down or the twin cannot be established. */
async function ensureTwin(sid: string, cwd?: string): Promise<unknown | null> {
  const { isDshHostReady } = await import('@/dsh/host.js');
  if (!isDshHostReady()) return null;
  const { ensureLuckyAgent, getDshSession } = await import('@/dsh/loop.js');
  await ensureLuckyAgent(sid, undefined, cwd);
  return getDshSession(sid);
}

/** Append one event to the twin's log. */
function appendEvent(session: unknown, type: string, data: unknown): void {
  const append = (session as unknown as { append(t: string, d: unknown): unknown }).append.bind(session);
  append(type, data);
}

/** Append a request/header binding record — the dsh-native home for the
 *  session's model/effort. reason mirrors events.ts: 'initial' on a header-
 *  less log, 'change' over an existing one. */
function appendBinding(twin: unknown, header: { provider: string; model: string; reasoningEffort?: string }, hasHeader: boolean): void {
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

/** Persist one config change. Model/effort land as request/header binding
 *  records on the twin's log (when the host is up and the values differ from
 *  the log fold); every field mirrors onto the legacy row while one exists
 *  (pre-migration — cwd re-pins, persona, chrome, turn markers have no log
 *  home). Returns false when nothing could be persisted. */
export async function storeConfig(sessionId: string, config: SessionConfig): Promise<boolean> {
  const twin = await ensureTwin(sessionId, config.cwd);
  const events = ((twin as { events?: readonly SessionEvent[] } | null | undefined)?.events ?? []) as readonly SessionEvent[];
  const fold = twin ? foldDshMeta(events) : undefined;
  const row = await readLegacy(sessionId);
  let appended = false;
  if (twin) {
    const binding = await buildBinding(fold?.header, config.model);
    if (binding) {
      appendBinding(twin, binding, fold?.header !== undefined);
      appended = true;
    }
  }
  if (row) await writeLegacyRow(sessionId, config);
  if (appended || row) {
    invalidateCacheFor(sessionId);
    if (twin && appended) await flushTwin(sessionId, twin);
    return true;
  }
  // No log record to append and no row to mirror: the config already states
  // the store (an unbound session cleared again, a re-set of the same
  // binding) — a no-op success, not a failure.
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
  if (!(await hasLegacyRow(sessionId))) {
    // Log-backed sessions without a legacy row: keep the creation binding
    // (same value = a no-op the chat path sends every message).
    return s.config.cwd === resolved;
  }
  return storeConfig(sessionId, { ...s.config, cwd: resolved });
}

/** Read the session's pinned working directory, or undefined when the session
 *  has none (tools then fall back to process.cwd()). */
export async function getSessionCwd(sessionId: string): Promise<string | undefined> {
  const s = await getSession(sessionId);
  return s?.config.cwd;
}

/** Unpin a session's working directory — effective only while a legacy row
 *  exists (see setSessionCwd). */
export async function clearSessionCwd(sessionId: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  if (!(await hasLegacyRow(sessionId))) return s.config.cwd === undefined;
  return storeConfig(sessionId, { ...s.config, cwd: undefined });
}

/** Resolve a user-supplied cwd to an absolute, existing directory — `~`
 *  expanded, invalid/missing dirs rejected. Returns undefined when unusable. */
async function resolveSessionCwd(input: string): Promise<string | undefined> {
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
      | { rename(session: unknown, title: string): unknown; refresh(session: unknown): Promise<unknown> }
      | undefined;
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
 *  so the session keeps the model across restarts (dsh-native). */
export async function setSessionModel(sessionId: string, modelId: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  return storeConfig(sessionId, { ...s.config, model: modelId });
}

/** Set the per-session reasoning effort. The choice is owned by the dsh
 *  luckyEffort service (applied on the agent/request waterfall by the
 *  @lucky/dsh-effort plugin); the legacy row mirrors it while one exists
 *  (the pre-migration engine reads the row). "auto" clears the override so
 *  the default (max) applies. Returns false when nothing could be
 *  persisted. */
export async function setSessionEffort(sessionId: string, effort: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  let wrote = false;
  const row = await readLegacy(sessionId);
  if (row) {
    await writeLegacyRow(sessionId, { ...s.config, effort, updatedAt: Date.now() });
    wrote = true;
  }
  try {
    const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
    if (isDshHostReady()) {
      const ctx = await getDshContext();
      const svc = ctx.get('luckyEffort') as { set(sid: string, level: string): Promise<void> } | undefined;
      if (svc) {
        await svc.set(sessionId, effort);
        wrote = true;
      }
    }
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sessionId }, 'dsh effort write failed');
  }
  if (wrote) invalidateCacheFor(sessionId);
  return wrote;
}

/** Merge a partial update into the session's metadata (read-modify-write).
 *  Model/effort changes land as binding records on the log; the rest mirrors
 *  onto the legacy row while one exists (pre-migration — persona, chrome and
 *  turn markers have no dsh-log home and are dropped once the row is gone).
 *  Best-effort; returns false if the session id is unknown. */
export async function patchSession(sessionId: string, patch: Partial<SessionConfig>): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  const next: SessionConfig = { ...s.config, ...patch, updatedAt: Date.now() };
  return storeConfig(sessionId, next);
}

/** Mark a turn as in-flight (called at turn start; cleared on clean finalize).
 *  A marker left behind at hydrate time means the previous turn was killed or
 *  crashed mid-flight. Legacy-engine state — mirrored onto the legacy row
 *  while one exists (restart hot-recovery ends with the dsh loop). */
export async function markTurnInFlight(sessionId: string, reason?: string): Promise<boolean> {
  return patchSession(sessionId, {
    inFlightTurn: { startedAt: Date.now(), ...(reason ? { reason } : {}) },
    resumePending: undefined,
  });
}

/** Mark a turn interrupted in-process (aborted). Sets `resumePending` so the
 *  next hydrate injects the recovery note. */
export async function markTurnInterrupted(sessionId: string, reason?: string): Promise<boolean> {
  return patchSession(sessionId, {
    resumePending: { since: Date.now(), ...(reason ? { reason } : {}) },
    inFlightTurn: undefined,
  });
}

/** Clear both turn markers (clean finalize, or after hydrate has consumed them). */
export async function clearTurnMarkers(sessionId: string): Promise<boolean> {
  return patchSession(sessionId, { inFlightTurn: undefined, resumePending: undefined });
}

/** Absorb one legacy row into its session's dsh log — the migrate-sessions
 *  tail. ensureLuckyAgent's native projection already seeds a fresh log's
 *  title and cwd from the row; this appends a user-title event when an
 *  EXISTING log carries a title older than the row's (a host-down rename
 *  predating the dsh era), and materializes the row's model/effort binding
 *  as a request/header record when the log does not carry it yet (a binding
 *  made before the log existed). Returns false when the host can't serve
 *  the log. */
export async function absorbLegacyRow(sid: string, row: SessionConfig | null): Promise<boolean> {
  const twin = await ensureTwin(sid, row?.cwd);
  if (!twin) return false;
  if (row) {
    const events = (twin as { events?: readonly SessionEvent[] }).events ?? [];
    const fold = foldDshMeta(events);
    if (row.title && row.title !== fold.title && (!fold.titleTime || (row.updatedAt ?? 0) > fold.titleTime)) {
      appendEvent(twin, 'session/title', { title: row.title, messageSeqs: [], source: { kind: 'user' } });
    }
    const binding = await buildBinding(fold.header, row.model ?? '');
    if (binding) appendBinding(twin, binding, fold.header !== undefined);
    if ((EXPLICIT_EFFORTS as readonly string[]).includes(row.effort ?? '')) {
      await writeDshEffort(sid, row.effort as string);
    }
  }
  invalidateCacheFor(sid);
  await flushTwin(sid, twin);
  return true;
}

/** Every session the dsh store knows: persisted headers (archived ones are
 *  dsh-deleted — filtered out) with configs folded per session, plus legacy
 *  session.json rows whose logs don't exist yet (pre-migration). */
export async function listSessions(): Promise<SessionConfig[]> {
  const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
  const rows = new Map<string, SessionConfig>();
  if (isDshHostReady()) {
    try {
      const ctx = await getDshContext();
      const persistence = ctx.sessionPersistence as {
        list(): Promise<Array<{ id: string; createdAt: number; cwd?: string }>>;
      };
      const archived = new Set(
        ((ctx.get('workspaceRegistry') as { archivedSessionIds?: readonly string[] } | undefined)?.archivedSessionIds ??
          []) as readonly string[]
      );
      const listed = new Set<string>();
      for (const header of await persistence.list()) {
        listed.add(header.id);
        if (archived.has(header.id)) continue;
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
  try {
    const entries = await readdir(SESSIONS_DIR, { withFileTypes: true });
    const dirs = entries.filter((d) => d.isDirectory());
    await Promise.all(
      dirs.map(async (d) => {
        if (rows.has(d.name)) return;
        const legacy = await readLegacy(d.name);
        if (legacy) rows.set(d.name, legacy);
      })
    );
  } catch {
    /* no legacy dir — dsh rows only */
  }
  return [...rows.values()];
}

export async function getOrCreateSession(id: string): Promise<SessionConfig> {
  return (await getSession(id))?.config || (await createSession(id));
}

export async function deleteSession(id: string): Promise<boolean> {
  try {
    // dsh-native delete parity FIRST: the web sidebar's remove IS a workspace
    // archive — hide the twin from every dsh surface (durable in the
    // registry's storage) before tearing the live twin down. Without this a
    // deleted lucky session resurrects in the dsh sidebar on the next boot.
    try {
      const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
      if (isDshHostReady()) {
        const ctx = (await getDshContext()) as { workspaceRegistry?: { archiveSession(sid: string): Promise<void> } };
        await ctx.workspaceRegistry?.archiveSession(id);
      }
    } catch {
      /* host down or session unknown to the registry — teardown below still runs */
    }
    // Drop the dsh twin (agent registry + live session entry) so the
    // dsh UI stops listing a session whose lucky store is about to vanish.
    try {
      const { disposeDshTwin } = await import('@/dsh/loop.js');
      disposeDshTwin(id);
    } catch {
      /* dsh host down — nothing to tear down */
    }
    // Close SqliteSaver's handle first — on Windows an open SQLite file
    // locks the dir and rm returns EBUSY even with force:true.
    try {
      const { getCheckpointer } = await import('@/agents/checkpoint/index.js');
      await getCheckpointer().deleteThread(id);
    } catch {
      /* agent cold — fine */
    }
    // Drop the cache BEFORE rm: deleteThread already wiped the checkpoint
    // rows, so if rm then fails (locked file on Windows) a stale cached
    // transcript must not mask the now-empty store.
    invalidateCacheFor(id);
    await rm(sessionDir(id), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** Wipe a session's checkpoint history; the session row is kept so it
 *  reappears. The shared history.jsonl is intentionally left intact (audit
 *  log, not conversation state). Used by /clear and by agent delete for
 *  sessions that can't be rm'd (shared / active / main). */
export async function resetSession(id: string): Promise<boolean> {
  const session = await getSession(id);
  if (!session) return false;
  try {
    const { getCheckpointer } = await import('@/agents/checkpoint/index.js');
    await getCheckpointer().deleteThread(id);
  } catch {
    /* agent cold — checkpoint may not exist yet, that's fine */
  }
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
