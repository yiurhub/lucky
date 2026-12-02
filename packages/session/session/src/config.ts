/** Session lifecycle: create / read / list / delete / reset / set-model.
 *  A facade over the dsh session log — the log is the only metadata store.
 *  id/createdAt/cwd live in the log header, the display title in native
 *  `session/title` events, the model binding in `request/header`
 *  EpochHeaders, and the persona binding in config.json's `personas` map.
 *  No custom log event types are used — dsh's persistence refuses unknown
 *  types on cold reads (its event catalog is closed to out-of-repo plugins). */
import { join, resolve } from 'path'
import { homedir } from 'os'
import { access } from 'fs/promises'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
// The ambient `ctx.sessionPersistence` typing rides this module's cordis merge.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- type-only, load-bearing for the cordis merge
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
// Type-only, load-bearing: the ambient `ctx.sessionController` typing rides
// this module's declaration merge, and a program that reaches this file
// without it reads the seat as absent.
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionConfig } from './types.js'
import { SessionConfigSchema } from './types.js'
import { invalidate } from '@lucky/bootstrap/cache.js'
import { dispatch, EVENTS } from '@lucky/events'
import { getLuckyDir } from '@lucky/home-paths'
import { getDefaultCwd, loadConfig, writeConfig, reloadConfig } from '@lucky/settings/store.js'
import { dshSessionLog, dshLogVersion, invalidateDshReads } from '@lucky/dsh-core/read.js'
import { foldSelection, nextSelection, routeOf, type Route } from './selection.js'
import { forgetFirstPrompt } from './messages.js'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

const log = logger('session-config')

/** One session-log metadata fold: the fields getSession resolves. */
interface MetaFold {
  title?: string
  /** Time of the last title event — the migration's row-vs-log freshness test. */
  titleTime?: number
  /** dsh's `modelSelection` state folded out of this log (see ./selection.ts):
   *  the choice the next request will use. */
  selection?: Route
}

/** Fold the metadata-relevant markers out of one session log: the last-wins
 *  title event and dsh's model-selection state. */
function foldDshMeta(events: readonly SessionEvent[]): MetaFold {
  const fold: MetaFold = { selection: nextSelection(foldSelection(events)) }
  for (const ev of events as ReadonlyArray<{ type: string; time: number; data?: unknown }>) {
    const data = ev.data as { title?: unknown } | undefined
    if (ev.type === 'session/title' && typeof data?.title === 'string') {
      fold.title = data.title
      fold.titleTime = ev.time
    }
  }
  return fold
}

/** Reconstruct a lucky model id from a header pair (the inverse of the split
 *  events.ts logs): `provider/model`, except the `lucky` placeholder. */
function modelIdOf(header: { provider: string; model: string }): string {
  return header.provider === 'lucky' ? header.model : `${header.provider}/${header.model}`
}

/** Split a lucky model id into the provider/model pair the log stores.
 *  Mirrors events.ts provenance resolution: the providers registry resolves
 *  the provider when it knows the id, else the id's own prefix (`lucky` only
 *  for bare ids — those round-trip back unchanged). */
export async function splitModelId(modelId: string): Promise<{ provider: string; model: string }> {
  let provider: string | undefined
  try {
    const { getEffectiveModelConfig } = await import('@lucky/providers')
    provider = getEffectiveModelConfig(modelId)?.provider
  } catch {
    /* providers registry cold — prefix fallback below */
  }
  // FIRST slash: provider ids never carry one, while a catalog model id may
  // (`openrouter/anthropic/claude-…`), and the pair must round-trip verbatim.
  const idx = modelId.indexOf('/')
  const bare = idx !== -1 ? modelId.slice(idx + 1) : modelId
  return { provider: provider ?? (idx !== -1 ? modelId.slice(0, idx) : 'lucky'), model: bare }
}

/** The session's live model/effort from dsh's own `modelSelection` projection
 *  (`pending ?? lastUsed`), for a Session the tree still has attached — its
 *  in-memory fold runs ahead of the persisted log. Undefined when the host is
 *  down, the session is not attached, or the projection is not registered;
 *  the log fold stands. */
async function attachedRoute(sid: string): Promise<Route | undefined> {
  try {
    const { isAgentRuntimeReady, getAgentContext } = await import('@lucky/agent-runtime')
    if (!isAgentRuntimeReady()) return undefined
    const ctx = await getAgentContext()
    const session = ctx.sessions.get(sid)
    if (!session) return undefined
    const state = ctx.sessionProjections.stateOf(session, 'modelSelection')
    const picked = state?.pending ?? state?.lastUsed
    return picked ? routeOf(picked) : undefined
  } catch {
    return undefined
  }
}

/** Overlay the live selection onto a folded config — model/effort are the only
 *  fields dsh's projection owns. */
function withRoute(config: SessionConfig, route: Route | undefined): SessionConfig {
  if (!route) return config
  return {
    ...config,
    model: modelIdOf(route),
    effort: route.reasoningEffort ?? 'auto',
  }
}

/** Build a SessionConfig from one dsh log observation: title/model/effort
 *  fold from the log's native records, cwd from the log header. The persona
 *  binding is config.json's (getSessionPersona). */
function configFromLog(
  id: string,
  log: { header: { id: string; createdAt: number; cwd?: string }; events: SessionEvent[] },
): Promise<SessionConfig> {
  const { header, events } = log
  const fold = foldDshMeta(events)
  const route = fold.selection
  const model = route ? modelIdOf(route) : ''
  const effort = route?.reasoningEffort
  const cwd = header.cwd
  const lastEventTime = events.length > 0 ? events[events.length - 1]?.time : undefined
  const meta = readMeta(id)
  return Promise.resolve(SessionConfigSchema.parse({
    id,
    ...(cwd !== undefined ? { cwd } : {}),
    model,
    ...(effort !== undefined ? { effort } : {}),
    createdAt: header.createdAt,
    updatedAt: lastEventTime || header.createdAt,
    ...(fold.title !== undefined ? { title: fold.title } : {}),
    ...(Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined)) as Record<string, unknown>),
  }))
}

/** Conversation-list UI state (pin/order/group/type/cli) — the fields the
 *  log cannot carry live in config.json's `sessionMeta` map, the same
 *  single-source pattern as the persona binding. */
const META_KEYS = ['customTitle', 'pinned', 'pinOrder', 'sortOrder', 'type', 'cli', 'group'] as const
type MetaKey = (typeof META_KEYS)[number]

function readMeta(id: string): Partial<Record<MetaKey, unknown>> {
  return loadConfig().sessionMeta?.[id] ?? {}
}

/** Merge one patch into a session's own config entry. The lifecycle stamps
 *  ride the same writer as the list-UI keys ({@link META_KEYS} stays the
 *  whitelist the PATCH route accepts). */
function writeMeta(id: string, patch: Record<string, unknown>): void {
  const cfg = loadConfig()
  writeConfig({
    ...cfg,
    sessionMeta: { ...(cfg.sessionMeta ?? {}), [id]: { ...(cfg.sessionMeta?.[id] ?? {}), ...patch } },
  })
  reloadConfig()
}

/** Per-session config fold memo keyed on the log's change signal (live twin
 *  event count, else the persistence revision) — repeated reads (engine turn
 *  entry, route polls) refold only when the session's log moved. */
const metaMemo = new Map<string, { ver: number | string; config: SessionConfig }>()

/** Whether `id` is one lucky hides: dsh archived it, and an archive IS dsh's
 *  delete — its own surfaces stop showing the id, and it has no inverse
 *  (`archiveSession` is the whole API; the "unarchiving restores its position"
 *  note in @deepseek-ai/dsh-workspace describes a capability that does not
 *  exist yet). So this is exactly dsh's own rule, read from dsh's own registry:
 *  lucky's list and dsh's sidebar cannot disagree about which sessions exist.
 *  A consequence worth stating plainly: an id that was deleted is spent —
 *  dsh's `create` adopts an existing identity rather than minting a second log
 *  under it, so re-creating that id produces a session dsh still hides. The
 *  create route refuses it instead of handing back a row nobody lists. */
export async function isDeleted(id: string): Promise<boolean> {
  return isArchived(id)
}

/** Whether the dsh workspace registry archived `id`. False when the host is
 *  down. */
async function isArchived(id: string): Promise<boolean> {
  try {
    const { isAgentRuntimeReady, getAgentContext } = await import('@lucky/agent-runtime')
    if (!isAgentRuntimeReady()) return false
    const ctx = await getAgentContext()
    const archived = (ctx.get('workspaceRegistry') as { archivedSessionIds?: readonly string[] } | undefined)
      ?.archivedSessionIds
    return archived?.includes(id) ?? false
  } catch {
    return false
  }
}

/** Resolve a session's config: dsh log first (host up + log exists), then
 *  the legacy row (pre-migration). Null when neither knows the id — or when
 *  the session was deleted (dsh-archived). */
export async function getSession(id: string): Promise<{ config: SessionConfig } | null> {
  try {
    if (await isDeleted(id)) return null
    const live = await attachedRoute(id)
    const version = await dshLogVersion(id)
    const cached = version !== null ? metaMemo.get(id) : undefined
    if (cached && cached.ver === version) return { config: withRoute(cached.config, live) }
    const log = await dshSessionLog(id)
    if (!log) return null
    const config = await configFromLog(id, log)
    if (version !== null) metaMemo.set(id, { ver: version, config })
    return { config: withRoute(config, live) }
  } catch (e) {
    log.debug({ err: errorMessage(e), id }, 'getSession failed')
    return null
  }
}

/** Ensure the session's native dsh agent exists (restore an existing log,
 *  else create) and return its live session. Null when the host is down or
 *  the agent cannot be established. */
async function ensureTwin(sid: string, cwd?: string): Promise<unknown> {
  const { ensureDshAgent } = await import('@lucky/dsh-core/loop.js')
  const agent = await ensureDshAgent(sid, { cwd })
  return agent?.session ?? null
}

/** Append one event to the twin's log. */
function appendEvent(session: unknown, type: string, data: unknown): void {
  const append = (session as { append(t: string, d: unknown): unknown }).append.bind(session)
  append(type, data)
}

/** Flush the twin's buffered events to durable storage — awaited so API
 *  responses see the write landed. */
async function flushTwin(sid: string, session: unknown): Promise<void> {
  try {
    const { getAgentContext } = await import('@lucky/agent-runtime')
    const ctx = await getAgentContext()
    await ctx.sessions.flush(session)
  } catch (e) {
    log.warn({ err: errorMessage(e), sid }, 'dsh twin flush failed')
  }
}

/** Select the session's model/effort through dsh's own business API — the same
 *  call dsh's own picker makes (`SessionController.selectModel`). It logs the
 *  `model/selection` record the next request consumes, validates the route
 *  through dsh's LLM service, and — dsh's own semantics — saves the pick as
 *  the deployment default model too. Returns false when the host is down or
 *  dsh rejects the route.
 *
 *  Durable storage is dsh's own business: the append lands in the live log (the
 *  change signal every lucky read keys on) and dsh flushes it on its own
 *  schedule, exactly as it does for its own picker. No flush, no bus event —
 *  the committed selection moves dsh's `modelSelection` projection and the
 *  host boot's change feed turns that into `session:meta-changed`. */
async function selectDshModel(sessionId: string, route: Route): Promise<boolean> {
  try {
    const { getAgentContext } = await import('@lucky/agent-runtime')
    const { markSelfPick } = await import('@lucky/dsh-core/selection-source.js')
    const ctx = await getAgentContext()
    // Marked as lucky's own write: the dsh→bound-session mirror must not
    // bounce a console/route pick back onto another conversation.
    await markSelfPick(() => ctx.sessionController.selectModel({
      sessionId,
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
    }))
    return true
  } catch (e) {
    log.warn({ err: errorMessage(e), sessionId, route }, 'dsh selectModel failed')
    return false
  }
}

/** Establish the session in dsh's own store — the call dsh's own client makes
 *  for a new conversation (`SessionController.create`), which reuses the named
 *  id only while it is an unarchived blank session. The cwd lands as the log
 *  header, and the workspace membership is the second write dsh's own
 *  workspaceId route performs. Best-effort: with the host still booting the
 *  row stays lucky-side, and the twin forms on the session's first turn
 *  (`ensureDshAgent`). */
async function createDshSession(sid: string, cwd?: string): Promise<void> {
  try {
    const { getAgentContext } = await import('@lucky/agent-runtime')
    // The host boot hook runs while the runtime's `ready` latch is still
    // false, so awaiting the published tree is the readiness test: it
    // resolves once the host's services exist, which is exactly what this
    // write needs.
    const ctx = await getAgentContext()
    // Already established: nothing to create. Asking anyway is not harmless —
    // a session whose header carries a DIFFERENT cwd is refused
    // (`session "<id>" belongs to "<dir>"`, dsh's own conflict guard), and
    // swallowing that left a session that exists in lucky's config but that
    // dsh cannot read back: every route 404s it, `/bind` included.
    const known = (await ctx.sessionPersistence.list()).some(h => h.header.id === sid)
    if (known) return
    // The cwd MUST ride this call: dsh writes it into the log header, the
    // header is immutable, and it is what every tool of the session runs in.
    // Omitted, dsh falls back to ITS OWN process directory — `process.cwd()` of
    // this backend (the install dir), not the caller's project — and the
    // workspace attach below then refuses the mismatch in silence. Same policy
    // the twin applies (`ensureDshAgent`): the caller's pin, else the
    // configured default workspace, else this process's directory.
    const workspaceCwd = cwd ?? getDefaultCwd() ?? process.cwd()
    const created = await ctx.sessionController.create({ sessionId: sid, cwd: workspaceCwd })
    // dsh reuses the named id only while it is an unarchived blank session;
    // any other match mints a different one. Continuing with `sid` would point
    // the workspace attach and the model select at a session dsh never made.
    const createdId = (created as { sessionId?: string }).sessionId
    if (createdId !== undefined && createdId !== sid) {
      log.error(
        { sessionId: sid, createdId },
        'dsh session create returned a different id — abandoning the row',
      )
      return
    }
    // The workspace membership is the create's second half (dsh's own
    // workspaceId route writes both), for the same cwd the header carries —
    // without it the session is grouped nowhere in dsh's sidebar.
    const { attachWorkspace } = await import('@lucky/dsh-core/loop.js')
    await attachWorkspace(ctx, sid, workspaceCwd)
  } catch (e) {
    // Loud: a session dsh never learned about is unreadable by every route,
    // so this is not a detail to bury in a debug line.
    log.error({ err: errorMessage(e), sessionId: sid }, 'dsh session create failed')
  }
}

/** Idempotent: a re-create returns the existing config without clobbering createdAt. */
export async function createSession(
  sessionId: string,
  persona?: string,
  model?: string,
  cwd?: string,
): Promise<SessionConfig> {
  const existing = await getSession(sessionId)
  if (existing) {
    invalidateCacheFor(existing.config.id)
    return existing.config
  }
  const sid = sessionId || randomUUID()
  const now = Date.now()
  const resolvedCwd = cwd ? await resolveSessionCwd(cwd) : undefined
  const config = SessionConfigSchema.parse({
    id: sid,
    persona: persona || 'lucky',
    // Empty = follow dsh's global default (`agentDefaultModel`) the way an
    // unbound session does. Only pin a concrete model when the caller explicitly
    // chose one, so switching the default in Providers takes effect at once.
    model: model || '',
    // Hermes `session_cwd` / CC `cwd` parity: an explicitly provided (and
    // existing) working directory is pinned on the session — it becomes the
    // log header's cwd (the dsh workspace grouping). Omitted → the field
    // stays absent and tools fall back to process.cwd().
    ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
    createdAt: now,
    updatedAt: now,
  })
  // An explicit create-time model is a selection, not a log rewrite: it goes
  // through dsh's own API so the tree, its UI and the next request all agree.
  // Best-effort: when the host is down the row stays ephemeral (the twin + log
  // form on the first host-up entry).
  // The row exists dsh-side before anything reads it back: a created session IS
  // a dsh session, so the store dsh lists from carries it from the first poll.
  await createDshSession(sid, resolvedCwd)
  // dsh's own create binds nothing: a session with no selection of its own
  // resolves dsh's global default per request. lucky adds no step here — an
  // explicit create-time model is the only thing that writes a selection.
  if (config.model) await selectDshModel(sid, await splitModelId(config.model))
  // An explicit create-time persona binds through config.json's personas map
  // (the log cannot carry it — without this the binding would evaporate with
  // the in-memory row above). Unknown ids stay unbound (default persona)
  // rather than being persisted.
  if (persona) {
    try {
      await access(join(getLuckyDir(), 'characters', persona, 'persona.json'))
      const cfg = loadConfig()
      writeConfig({ ...cfg, personas: { ...(cfg.personas ?? {}), [sid]: persona } })
      reloadConfig()
    } catch {
      /* unknown persona id — leave the session unbound */
    }
  }
  return config
}

/** Pin a session's working directory. The log header is immutable (it owns
 *  the dsh workspace grouping), so a re-pin mirrors onto the legacy row
 *  while one exists; a session whose header carries a different cwd can only
 *  be re-homed by creating a new session (dsh-native). Returns false for an
 *  unknown session or a non-existent directory. */
export async function setSessionCwd(sessionId: string, cwd: string): Promise<boolean> {
  const s = await getSession(sessionId)
  if (!s) return false
  const resolved = await resolveSessionCwd(cwd)
  if (!resolved) return false
  // The log header owns cwd (the dsh workspace grouping); a re-pin can only
  // restate the creation binding — same value = the no-op the chat path
  // sends every message.
  return s.config.cwd === resolved
}

/** Read the session's pinned working directory, or undefined when the session
 *  has none (tools then fall back to process.cwd()). */
export async function getSessionCwd(sessionId: string): Promise<string | undefined> {
  const s = await getSession(sessionId)
  return s?.config.cwd
}

/** Unpin a session's working directory — the header is immutable, so this
 *  only reports whether the session has no pin. */
export async function clearSessionCwd(sessionId: string): Promise<boolean> {
  const s = await getSession(sessionId)
  return s ? s.config.cwd === undefined : false
}

/** Resolve a user-supplied cwd to an absolute, existing directory — `~`
 *  expanded, invalid/missing dirs rejected. Returns undefined when unusable. */
export async function resolveSessionCwd(input: string): Promise<string | undefined> {
  const expanded = input.startsWith('~') ? join(homedir(), input.slice(1)) : input
  const abs = resolve(expanded)
  try {
    await access(abs)
    return abs
  } catch {
    return undefined
  }
}

/** Set the session's display title. A concrete title goes through dsh's
 *  native rename (user-source event — pins the title, normalized); null
 *  clears it back to the derived fallback via the native unpin/refresh.
 *  Returns false for an unknown session or a host-down write. */
export async function setSessionTitle(sessionId: string, title: string | null): Promise<boolean> {
  const s = await getSession(sessionId)
  if (!s) return false
  const twin = await ensureTwin(sessionId, s.config.cwd)
  if (!twin) return false
  try {
    const { getAgentContext } = await import('@lucky/agent-runtime')
    const ctx = await getAgentContext()
    const titleService = ctx.get('sessionTitle') as
      { rename(session: unknown, title: string): unknown; refresh(session: unknown): Promise<unknown> } | undefined
    if (titleService) {
      if (title === null || title === '') await titleService.refresh(twin)
      else titleService.rename(twin, title)
    } else if (title !== null && title !== '') {
      appendEvent(twin, 'session/title', { title, messageSeqs: [], source: { kind: 'user' } })
    }
  } catch (e) {
    log.warn({ err: errorMessage(e), sessionId }, 'dsh title write failed')
  }
  invalidateCacheFor(sessionId)
  await flushTwin(sessionId, twin)
  return true
}

/** Set the per-session model through dsh's own selection API. The model must
 *  be a concrete route: dsh's selection is durable and append-only, so there
 *  is no "clear it" — and the global default (dsh's `agentDefaultModel`) is a
 *  different setting, never a session binding. Takes effect on
 *  the NEXT invoke (the in-flight call, if any, finishes with the old model).
 *  Returns false for an unknown session, an empty id, or a route dsh refuses. */
export async function setSessionModel(sessionId: string, modelId: string): Promise<boolean> {
  const s = await getSession(sessionId)
  if (!s || !modelId) return false
  return selectDshModel(sessionId, await splitModelId(modelId))
}

/** Set the per-session reasoning effort through dsh's own selection API — dsh
 *  validates the level against the bound model's effort ids and refuses the
 *  call otherwise, the same check a turn would get. The pick keeps the
 *  session's current route; "auto" omits the effort so the model's own default
 *  applies. Returns false for an unknown session unbound to a model or a level
 *  dsh refuses. */
export async function setSessionEffort(sessionId: string, effort: string): Promise<boolean> {
  const s = await getSession(sessionId)
  if (!s) return false
  // A session with no selection of its own follows dsh's global default; the
  // effort pick is a selection on that same route, not a refusal.
  let modelId = s.config.model
  if (!modelId) {
    const { getGlobalDefaultModel } = await import('@lucky/providers')
    modelId = getGlobalDefaultModel()
  }
  if (!modelId) return false
  const route = await splitModelId(modelId)
  return selectDshModel(sessionId, { ...route, ...(effort === 'auto' ? {} : { reasoningEffort: effort }) })
}

/** Merge a partial update into the session's metadata. A model change is a
 *  selection (dsh's own API, so dsh's UI and the next request see it);
 *  log-unrepresentable fields (pin/order/group/type/cli and the persona
 *  binding) go to their config.json maps. Returns false when the session id is
 *  unknown or the model change was refused. */
export async function patchSession(sessionId: string, patch: Partial<SessionConfig>): Promise<boolean> {
  const s = await getSession(sessionId)
  if (!s) return false
  const meta: Partial<Record<MetaKey, unknown>> = {}
  for (const k of META_KEYS) {
    const v = (patch as Record<string, unknown>)[k]
    if (v !== undefined) meta[k] = v
  }
  if (Object.keys(meta).length > 0) writeMeta(sessionId, meta)
  if (patch.persona !== undefined) {
    const cfg = loadConfig()
    writeConfig({ ...cfg, personas: { ...(cfg.personas ?? {}), [sessionId]: patch.persona } })
    reloadConfig()
  }
  if (patch.model !== undefined && patch.model !== s.config.model) {
    if (!(await setSessionModel(sessionId, patch.model))) return false
  }
  return true
}

/** Every session a user can list: persisted headers minus the two kinds dsh's
 *  own sidebar rule never shows — archived (dsh-deleted) sessions, and subagent
 *  children, which live under their parent's catalog rather than as top-level
 *  rows. Each config is folded from the session's log. */
export async function listSessions(): Promise<SessionConfig[]> {
  const { isAgentRuntimeReady, getAgentContext } = await import('@lucky/agent-runtime')
  const rows = new Map<string, SessionConfig>()
  if (isAgentRuntimeReady()) {
    try {
      const ctx = await getAgentContext()
      const archived = new Set(
        ((ctx.get('workspaceRegistry') as { archivedSessionIds?: readonly string[] } | undefined)?.archivedSessionIds ??
          []),
      )
      // One persistence read for the whole list: the old per-session
      // dshLogVersion call re-listed every header for every row (O(N²)).
      const persistence = await ctx.sessionPersistence.list()
      const versions = new Map<string, string | number | null>()
      const headers = []
      for (const { header, revision } of persistence) {
        if (header.origin === 'subagent') continue
        if (archived.has(header.id) && (await isDeleted(header.id))) continue
        const live = (ctx.sessions.get(header.id) as { seq?: number } | undefined)?.seq
        versions.set(header.id, live ?? String(revision))
        headers.push(header)
      }
      const listed = new Set(persistence.map(row => row.header.id))
      // Config folds are independent; run them together so disk latency
      // overlaps instead of adding one session at a time.
      const entries = await Promise.all(headers.map(async (header) => {
        const version = versions.get(header.id) ?? null
        const cached = metaMemo.get(header.id)
        if (cached && version !== null && cached.ver === version) return [header.id, cached.config] as const
        const log = await dshSessionLog(header.id)
        const config = log
          ? await configFromLog(header.id, log)
          : SessionConfigSchema.parse({
            id: header.id,
            model: '',
            ...(header.cwd !== undefined ? { cwd: header.cwd } : {}),
            createdAt: header.createdAt,
            updatedAt: header.createdAt,
          })
        if (version !== null) metaMemo.set(header.id, { ver: version, config })
        return [header.id, config] as const
      }))
      for (const [id, config] of entries) rows.set(id, config)
      for (const sid of [...metaMemo.keys()]) {
        if (!listed.has(sid)) metaMemo.delete(sid)
      }
      // A session the tree still has attached outranks the persisted log: its
      // selection lives in dsh's in-memory fold until the next flush.
      await Promise.all([...rows].map(async ([sid, config]) => {
        const live = await attachedRoute(sid)
        if (live) rows.set(sid, withRoute(config, live))
      }))
    } catch (e) {
      log.debug({ err: errorMessage(e) }, 'dsh session listing failed')
    }
  }
  return [...rows.values()]
}


/** Header-only list: no transcript/config fold. Titles and model overrides
 *  appear as soon as metaMemo has them (the boot prewarm fills it), otherwise
 *  the row is the id; the console hydrates one record at a time. */
export async function listSessionsLight(): Promise<SessionConfig[]> {
  const { isAgentRuntimeReady, getAgentContext } = await import('@lucky/agent-runtime')
  if (!isAgentRuntimeReady()) return []
  try {
    const ctx = await getAgentContext()
    const archived = new Set(
      ((ctx.get('workspaceRegistry') as { archivedSessionIds?: readonly string[] } | undefined)?.archivedSessionIds ?? []),
    )
    const persistence = await ctx.sessionPersistence.list()
    const rows: SessionConfig[] = []
    for (const { header } of persistence) {
      if (header.origin === 'subagent') continue
      if (archived.has(header.id) && (await isDeleted(header.id))) continue
      const cached = metaMemo.get(header.id)
      if (cached) { rows.push(cached.config); continue }
      rows.push(SessionConfigSchema.parse({
        id: header.id,
        model: '',
        ...(header.cwd !== undefined ? { cwd: header.cwd } : {}),
        createdAt: header.createdAt,
        updatedAt: header.createdAt,
      }))
    }
    return rows
  } catch (e) {
    log.debug({ err: errorMessage(e) }, 'dsh light session listing failed')
    return []
  }
}

export async function getOrCreateSession(id: string): Promise<SessionConfig> {
  return (await getSession(id))?.config || (await createSession(id))
}

/** The call sites that reach {@link deleteSession} — the archive is not
 *  otherwise observable (the registry write leaves no lucky-side trace), so a
 *  stranded archive can only be attributed by the tag its caller passes. */
type SessionDeleteCaller = 'api:sessions' | 'api:agent' | 'gateway:reset'

/** Unbind every gateway instance pointed at this session — a binding that
 *  outlives its session would drive a log that no longer exists (the next
 *  inbound message would resurrect it). The document is the gateway plugin's,
 *  so the clear rides its own service face — the same one the console route
 *  uses. Best-effort: the delete already happened. */
async function clearGatewayBindings(sessionId: string): Promise<void> {
  try {
    const { isAgentRuntimeReady, getAgentContext } = await import('@lucky/agent-runtime')
    if (!isAgentRuntimeReady()) return
    const ctx = await getAgentContext()
    const gw = ctx.get('luckyGateway') as
      | {
        config(): Promise<{ platforms?: Record<string, { sessionId?: string }> }>
        setSessionBinding(instanceId: string, sessionId: string | null): Promise<unknown>
      }
      | undefined
    if (!gw) return
    const platforms = (await gw.config()).platforms ?? {}
    for (const [instanceId, p] of Object.entries(platforms)) {
      if (p.sessionId === sessionId) {
        await gw.setSessionBinding(instanceId, null)
        log.info({ sessionId, instanceId }, 'gateway binding cleared — its session was deleted')
      }
    }
  } catch (e) {
    log.warn({ sessionId, err: errorMessage(e) }, 'gateway binding clear failed')
  }
}

/** A session-keyed config map with every entry whose id `keep` rejects
 *  dropped. Both drops below are the same filter with a different predicate. */
const pruneSessionKeys = <T>(map: Record<string, T> | undefined, keep: (id: string) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(map ?? {}).filter(([id]) => keep(id)))

/** Drop one session's own config entries — its persona binding and its list UI
 *  state — so a recreated id does not inherit them. Rewrites only when a key
 *  actually moved. The session's notes are its own store's business; the
 *  packages that hold both (`@lucky/memory`) drop them alongside. */
export function forgetSession(id: string): void {
  if (!id) return
  try {
    const cfg = loadConfig()
    // The hide is dsh's own archive (`isDeleted` reads it and nothing else);
    // this drops the id's lucky-side entries so nothing of the deleted session
    // is left for a DIFFERENT session to be created onto.
    writeConfig({
      ...cfg,
      personas: pruneSessionKeys(cfg.personas, key => key !== id),
      sessionMeta: pruneSessionKeys(cfg.sessionMeta, key => key !== id),
    })
    reloadConfig()
  } catch (e) {
    log.warn({ sessionId: id, err: errorMessage(e) }, 'session config forget failed')
  }
}

/** The ids of the sessions that exist: dsh's own persistence list, minus the
 *  ones lucky hides ({@link isDeleted}). Headers only — the session row list
 *  folds every transcript, which is far too much work for a sweep. */
export async function listSessionIds(): Promise<string[]> {
  const { isAgentRuntimeReady, getAgentContext } = await import('@lucky/agent-runtime')
  if (!isAgentRuntimeReady()) return []
  const ctx = await getAgentContext()
  const ids = (await ctx.sessionPersistence.list()).map(h => h.header.id)
  const hidden = await Promise.all(ids.map(id => isDeleted(id)))
  return ids.filter((_, i) => !hidden[i])
}

/** Drop every binding whose session no longer exists — the sweep for entries an
 *  unannounced removal leaves behind (dsh archives a session with no live twin
 *  silently, and a twin disposed while lucky was not watching announces nothing
 *  to it). The caller passes the live ids; an empty keep-set is refused so a
 *  failed read cannot wipe the bindings of sessions that do exist. */
export function forgetMissingSessions(live: Iterable<string>): number {
  try {
    const keep = new Set(live)
    if (keep.size === 0) return 0
    const cfg = loadConfig()
    const stale = Object.keys(cfg.personas ?? {}).filter(id => !keep.has(id))
    const metaStale = Object.keys(cfg.sessionMeta ?? {}).filter(id => !keep.has(id))
    if (stale.length === 0 && metaStale.length === 0) return 0
    writeConfig({
      ...cfg,
      personas: pruneSessionKeys(cfg.personas, id => keep.has(id)),
      sessionMeta: pruneSessionKeys(cfg.sessionMeta, id => keep.has(id)),
    })
    reloadConfig()
    log.info({ personas: stale.length, sessionMeta: metaStale.length }, 'dropped bindings for sessions that no longer exist')
    return stale.length + metaStale.length
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'session config sweep failed')
    return 0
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
      const { isAgentRuntimeReady, getAgentContext } = await import('@lucky/agent-runtime')
      if (isAgentRuntimeReady()) {
        const ctx = (await getAgentContext()) as {
          workspaceRegistry?: {
            archivedSessionIds?: readonly string[]
            archiveSession(sid: string): Promise<void>
          }
        }
        const registry = ctx.workspaceRegistry
        const alreadyArchived = registry?.archivedSessionIds?.includes(id) ?? false
        await registry?.archiveSession(id)
        log.info(
          { sessionId: id, caller, registryMounted: registry !== undefined, alreadyArchived },
          'session archived',
        )
      } else {
        log.warn({ sessionId: id, caller }, 'session archive skipped: dsh host down')
      }
    } catch (e) {
      log.warn({ sessionId: id, caller, err: errorMessage(e) }, 'session archive failed')
    }
    // Drop the dsh twin (agent registry + live session entry) so the
    // dsh UI stops listing a session whose lucky store is about to vanish.
    try {
      const { disposeDshTwin } = await import('@lucky/dsh-core/loop.js')
      disposeDshTwin(id)
    } catch {
      /* dsh host down — nothing to tear down */
    }
    // Drop the config bindings (persona + list UI state) so a recreated id
    // does not inherit them. The notes are dropped by the layers that hold
    // both stores — the delete route and the boot hook.
    forgetSession(id)
    invalidateCacheFor(id)
    await clearGatewayBindings(id)
    // The one delete no dsh event covers: dsh announces `session/disposed` only
    // for a session leaving its LIVE store, and a persisted conversation with no
    // live twin (the ordinary case for an old one) is archived silently. A
    // delete that DID dispose a twin announces twice — consumers re-read a
    // cached list, so the repeat is idempotent.
    dispatch(EVENTS.SESSION_REMOVED)
    return true
  } catch {
    return false
  }
}

/** Reset a session; the session row is kept so it reappears. The transcript
 *  is the dsh log now — /clear re-drives turns on the same log until the
 *  dsh-native clear lands, so only caches are dropped here. The shared
 *  dsh log is intentionally left intact (audit log, not state). */
export async function resetSession(id: string): Promise<boolean> {
  const session = await getSession(id)
  if (!session) return false
  invalidateCacheFor(id)
  return true
}

/** Drop every per-session cache key so the next reader re-reads the store
 *  (called by delete/reset/removeMessage). */
export function invalidateCacheFor(id: string): void {
  invalidate(`full:${id}`)
  invalidate(`hist:${id}`)
  invalidate(`stats:${id}:h`)
  invalidate(`stats:${id}:n`)
  invalidate(`archive:${id}:i`)
  invalidate(`archive:${id}:n`)
  metaMemo.delete(id)
  forgetFirstPrompt(id)
  invalidateDshReads(id)
}
