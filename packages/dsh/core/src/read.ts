/** dsh session log → lucky read models.
 *
 *  The dsh log is the conversation's source of truth; this module folds it
 *  back into the renderer-facing SessionMessage list, as two folds over
 *  upstream's own projection rules — the current surface
 *  (`ctx.sessionQuery.readSurface`, post-replacement model view) and the
 *  append-origin transcript (raw log, human-visible history).
 *  A session with no dsh records reads as `null` so every caller keeps its
 *  legacy checkpoint path. */
import { SessionId, isAppendSurfaceEvent, type SessionEvent, type SurfaceEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-compaction'
import type { ContextPressureProjection, TokenUsageProjection } from '@deepseek-ai/dsh-token-meter/client'
import { type ContentBlock, type TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionQueryEngine, SessionSurfaceSnapshot } from '@deepseek-ai/dsh-session-query'
import { getDshContext, isDshHostReady } from './host.js'
import type { SessionMessage, TrajectoryKind } from '@lucky/session'
import { estimateTokens } from '@lucky/session'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'

const log = logger('dsh-read')

/** Resolve the query engine (the base bundle mounts it; search stays disabled
 *  there while exact reads work). `null` when the host is down. */
async function query(): Promise<SessionQueryEngine | null> {
  if (!isDshHostReady()) return null
  try {
    const ctx = await getDshContext()
    return (ctx as { sessionQuery?: SessionQueryEngine }).sessionQuery ?? null
  } catch (e) {
    log.debug({ err: errorMessage(e) }, 'dsh query engine unavailable')
    return null
  }
}

/** Current surface events for one session, or `null` when the host is down or
 *  the log holds no records (SESSION_QUERY_SESSION_NOT_FOUND / empty fold). */
export async function loadDshSurface(sid: string): Promise<SessionSurfaceSnapshot | null> {
  const q = await query()
  if (!q) return null
  try {
    const snap = await q.readSurface(SessionId(sid))
    if (snap.events.length === 0) return null
    return snap
  } catch (e) {
    log.debug({ err: errorMessage(e), sid }, 'dsh surface read failed')
    return null
  }
}

/** Full raw log for one session (append-origin transcript source), or `null`
 *  when the host is down / the session has no dsh records. */
export async function loadDshRawLog(sid: string): Promise<SessionEvent[] | null> {
  const live = await attachedLog(sid)
  if (live) return live.events
  const q = await query()
  if (!q) return null
  try {
    const snap = await q.readSession(SessionId(sid))
    if (snap.events.length === 0) return null
    return snap.events
  } catch (e) {
    log.debug({ err: errorMessage(e), sid }, 'dsh raw log read failed')
    return null
  }
}

/** The header fields lucky's metadata fold reads off a session. */
interface SessionHeaderLike {
  id: string
  createdAt: number
  cwd?: string
}

interface LiveSessionLike {
  header: SessionHeaderLike
  seq?: number
  snapshotEvents?: () => readonly SessionEvent[]
}

let liveSessionLookup: ((sid: string) => LiveSessionLike | null) | undefined

/** `loop.ts` reads this module's helpers, so the twin map stays behind a
 *  one-time dynamic import; subsequent lookups reuse the resolved function
 *  instead of paying an import per session in list polls. */
async function getLiveSession(sid: string): Promise<LiveSessionLike | null> {
  if (liveSessionLookup === undefined) {
    const module = await import('./loop.js')
    liveSessionLookup = module.getDshSession
  }
  return liveSessionLookup(sid)
}

/** The attached session's in-memory events, or `null` when the tree does not
 *  hold it. dsh's own `inspect()` reads its sessions this way — no persistence
 *  round-trip for a session the process is already driving. */
async function attachedLog(sid: string): Promise<{ header: SessionHeaderLike; events: SessionEvent[] } | null> {
  try {
    const live = await getLiveSession(sid)
    const events = live?.snapshotEvents?.()
    return live && events ? { header: live.header, events: [...events] } : null
  } catch {
    return null
  }
}

/** Detached header + full raw log for one session — the metadata layer's
 *  single read: header (id/createdAt/cwd), `session/title` events, and the
 *  request/header EpochHeader fold (the session's model binding) all derive
 *  from one observation. `null` when the host is down / the log does not
 *  exist (callers keep their legacy-row path). */
export async function dshSessionLog(
  sid: string,
): Promise<{ header: { id: string; createdAt: number; cwd?: string }; events: SessionEvent[] } | null> {
  const live = await attachedLog(sid)
  if (live) return live
  const q = await query()
  if (!q) return null
  try {
    const snap = await q.readSession(SessionId(sid))
    return { header: snap.session, events: snap.events }
  } catch (e) {
    log.debug({ err: errorMessage(e), sid }, 'dsh session log read failed')
    return null
  }
}

/** The dsh projections lucky's session reads render from — the
 *  `sessionListMetadata` blank bit, the token-meter `contextPressure`, and its
 *  provider-reported cumulative `tokenUsage` totals — read from ONE
 *  live-preferred observation (cold reads are cached by persistence revision).
 *  They are the cheap source for a session row or its stats: dsh maintains
 *  them incrementally as events commit, so no caller has to fold a transcript.
 *  `blank` absent reads as `null`: callers must treat that as "not blank"
 *  (dsh's own `metadata?.blank ?? false`) so a missing value never hides a
 *  session. A null pressure means no route capacity has been reported yet. */
export async function dshSessionViews(sid: string): Promise<{
  blank: boolean | null
  contextPressure: ContextPressureProjection | null
  tokenUsage: TokenUsageProjection | null
}> {
  const q = await query()
  if (!q) return { blank: null, contextPressure: null, tokenUsage: null }
  let obs: Awaited<ReturnType<SessionQueryEngine['observeSession']>> | undefined
  try {
    obs = await q.observeSession(SessionId(sid))
    // These keys ride modules that declare them (session-controller and
    // token-meter), so read them structurally — a renamed key degrades to the
    // absent value rather than failing the row.
    const values = obs.projections?.values as
      | {
        sessionListMetadata?: { blank?: boolean }
        contextPressure?: ContextPressureProjection
        tokenUsage?: TokenUsageProjection
      }
      | undefined
    return {
      blank: values?.sessionListMetadata?.blank ?? null,
      contextPressure: values?.contextPressure ?? null,
      tokenUsage: values?.tokenUsage ?? null,
    }
  } catch (e) {
    log.debug({ err: errorMessage(e), sid }, 'dsh session view read failed')
    return { blank: null, contextPressure: null, tokenUsage: null }
  } finally {
    obs?.[Symbol.dispose]?.()
  }
}

/** Text of a message's content blocks. */
export function textOfBlocks(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map(b => b.text)
    .join('')
}

/** Reasoning text of a message's content blocks. */
export function reasoningOfBlocks(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: 'reasoning' }> => b.type === 'reasoning')
    .map(b => b.text)
    .join('')
}

/** callId → { name, args } from every assistant message's tool-call blocks —
 *  the same index the legacy reader built off AI `tool_calls`, so a tool row
 *  rehydrates its Input on reload. */
function buildCallIndex(events: readonly SurfaceEvent[]): Map<string, { name: string; args?: unknown }> {
  const idx = new Map<string, { name: string; args?: unknown }>()
  for (const ev of events) {
    if (ev.type !== 'assistant/message') continue
    for (const block of ev.data.message.content) {
      if (block.type !== 'tool-call') continue
      let args: unknown
      try {
        args = block.arguments ? JSON.parse(block.arguments) : {}
      } catch {
        args = {}
      }
      idx.set(block.id, { name: block.name, args })
    }
  }
  return idx
}

/** Disjoint dsh TokenUsage → the legacy SessionMessage usage fields. The wire
 *  counts `inputTokens` as the canonical prompt total (input + cache), so the
 *  cache split folds back in. */
function usageFields(usage: TokenUsage | undefined): Partial<SessionMessage> {
  if (!usage) return {}
  const input = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  const output = usage.outputTokens
  return {
    ...(input + output > 0 ? { usageTokens: input + output } : {}),
    ...(output > 0 ? { outputTokens: output } : {}),
    ...(input > 0 ? { inputTokens: input } : {}),
    ...(usage.cacheReadTokens ? { cacheRead: usage.cacheReadTokens } : {}),
    ...(usage.cacheWriteTokens ? { cacheWrite: usage.cacheWriteTokens } : {}),
    ...(usage.reasoningTokens ? { reasoningTokens: usage.reasoningTokens } : {}),
  }
}

/** One surface event → zero or one renderer row. Empty-content assistant
 *  messages (usage-host nodes) project to nothing, matching upstream's
 *  `deriveEventMessage`. */
function projectSurfaceEvent(
  ev: SurfaceEvent,
  callIndex: Map<string, { name: string; args?: unknown }>,
): SessionMessage | null {
  const base = { createdAt: ev.time, tokenCount: 0 }
  switch (ev.type) {
    case 'user/message': {
      // Upstream surface shape: the event data IS the message (no wrapper).
      const m = ev.data
      const content = textOfBlocks(m.content)
      if (!content) return null
      return { ...base, id: m.id, role: 'user', content, tokenCount: estimateTokens(content) }
    }
    case 'assistant/message': {
      const m = ev.data.message
      const content = textOfBlocks(m.content)
      const reasoning = reasoningOfBlocks(m.content)
      if (!content && !reasoning) return null
      const model = m.source.model
      return {
        ...base,
        id: m.id,
        role: 'assistant',
        content,
        tokenCount: estimateTokens(content),
        ...(reasoning ? { reasoning } : {}),
        ...usageFields(ev.data.usage),
        ...(model ? { modelName: model } : {}),
      }
    }
    case 'tool/result': {
      const m = ev.data.message
      const callId = m.source.callId
      const entry = callIndex.get(callId)
      // The result's text IS the message's own content (dsh's block map has no
      // nested tool-result block): read the blocks directly.
      const content = textOfBlocks(m.content)
      return {
        ...base,
        id: m.id,
        role: 'tool',
        content,
        toolName: entry?.name,
        toolArgs: entry?.args,
        tokenCount: estimateTokens(content),
      }
    }
    default:
      return null
  }
}

/** Fold surface events into renderer rows (one pass: index then project). */
function foldMessages(events: readonly SurfaceEvent[]): SessionMessage[] {
  const callIndex = buildCallIndex(events)
  const out: SessionMessage[] = []
  for (const ev of events) {
    const row = projectSurfaceEvent(ev, callIndex)
    if (row) out.push(row)
  }
  return out
}

/** Per-kind record counts of dsh's trajectory (`TrajectoryCellKind`). */
export type TrajectoryKindCounts = Record<TrajectoryKind, number>

/** PTC sub-dispatch payload — a log-only namespace owned by
 *  `@deepseek-ai/dsh-tools`, which the server does not depend on. */
interface PtcDispatchData {
  subCallId: string
}

/** Count one log's records into dsh's own trajectory kinds, mirroring the cell
 *  rules of dsh's ui-trajectory ledger over the durable events:
 *  - `system`: one per `system/message` that (re)establishes the effective
 *    prompt — an append always owns a cell, a replacement only when its text
 *    differs (ui-conversation `contract/system-prompt.ts` + the trajectory
 *    system-message Definition).
 *  - `compacted`: one per `compaction/start` (`trajectory-compaction-definition.ts`).
 *  - `user` / `context`: `user/message` split by `data.source.kind`
 *    (`conversation-nodes/message.ts`); the layout renders both as the `user`
 *    cell, so a claimed steering message counts the same as a turn opener.
 *  - `message`: one per `(turn, step)` assistant node, which
 *    `trajectory-assistant-definition.ts` keys `${turn}:${step}` and settles on
 *    `assistant/message`.
 *  - `tool`: assistant tool-call block ids unioned with `tool/result` call ids —
 *    `layout.ts` emits a cell per block and only adds another for a result no
 *    block claimed.
 *  - `subtool`: distinct `tool/ptc-dispatch*` sub-call ids, one nested cell each
 *    (`layout.ts` expandSubCalls).
 *  The inbox steering claim is the one client-only input here (an
 *  `agent/inbox/spliced` projection, not replayable from the log alone) — it
 *  picks `user` vs `steering` node kind, both of which count as the `user`
 *  cell. */
export function trajectoryKindCounts(events: readonly SessionEvent[]): TrajectoryKindCounts {
  const counts: TrajectoryKindCounts = {
    system: 0,
    user: 0,
    context: 0,
    compacted: 0,
    message: 0,
    tool: 0,
    subtool: 0,
  }
  const assistantSteps = new Set<string>()
  const callIds = new Set<string>()
  const subCallIds = new Set<string>()
  let effectiveSystem = ''
  for (const ev of events) {
    // The sub-dispatch pair is a log-only namespace of `@deepseek-ai/dsh-tools`,
    // which the server does not depend on — matched by type name.
    const type: string = ev.type
    if (type === 'tool/ptc-dispatch-start' || type === 'tool/ptc-dispatch') {
      subCallIds.add((ev as unknown as { data: PtcDispatchData }).data.subCallId)
      continue
    }
    switch (ev.type) {
      case 'system/message': {
        const text = textOfBlocks(ev.data.message.content)
        if (!text || (ev.surfaceOp !== 'append' && text === effectiveSystem)) break
        effectiveSystem = text
        counts.system++
        break
      }
      case 'compaction/start':
        counts.compacted++
        break
      case 'user/message':
        if (ev.data.source.kind === 'user') counts.user++
        else counts.context++
        break
      case 'assistant/message': {
        assistantSteps.add(`${ev.data.turn}:${ev.data.step}`)
        for (const block of ev.data.message.content) {
          if (block.type === 'tool-call') callIds.add(block.id)
        }
        break
      }
      case 'tool/result': {
        const callId = ev.data.message.source.callId
        if (callId) callIds.add(callId)
        break
      }
      default:
        break
    }
  }
  counts.message = assistantSteps.size
  counts.tool = callIds.size
  counts.subtool = subCallIds.size
  return counts
}

/** Per-session one-slot caches keyed by the log position they were folded at —
 *  a poll re-uses the previous fold until a new event lands. */
const surfaceCache = new Map<string, { key: number; value: SessionMessage[] }>()

/** The raw-log fold: renderer rows plus the trajectory-kind counts, both
 *  derived from ONE observation of the log. */
interface TranscriptFold {
  messages: SessionMessage[]
  kinds: TrajectoryKindCounts
}
const transcriptCache = new Map<string, { key: number; value: TranscriptFold }>()
const kindCache = new Map<string, { key: string | number; value: TrajectoryKindCounts }>()

function cachedFold(
  cache: Map<string, { key: number; value: SessionMessage[] }>,
  sid: string,
  key: number,
  fold: () => SessionMessage[],
): SessionMessage[] {
  const hit = cache.get(sid)
  if (hit && hit.key === key) return hit.value
  const value = fold()
  cache.set(sid, { key, value })
  return value
}

/** Drop a session's folded reads (delete/reset). */
export function invalidateDshReads(sid: string): void {
  surfaceCache.delete(sid)
  transcriptCache.delete(sid)
  kindCache.delete(sid)
  versionMemo.delete(sid)
}

/** Short memo for the persisted-revision lookup — list walks the whole store
 *  per call, and stats polls repeat it for unchanged sessions. */
const versionMemo = new Map<string, { until: number; value: number | string | null }>()
const VERSION_MEMO_MS = 1000

type DshCtx = Awaited<ReturnType<typeof getDshContext>>
let persistenceRevisions:
  | { ctx: DshCtx; promise: Promise<Map<string, string>> }
  | undefined

/** Concurrent version lookups from one poll share a single store walk; the
 *  in-flight entry clears as soon as the walk settles (no staleness window). */
function revisionsOf(ctx: DshCtx): Promise<Map<string, string>> {
  const hit = persistenceRevisions
  if (hit !== undefined && hit.ctx === ctx) return hit.promise
  const promise = ctx.sessionPersistence.list().then((rows) => {
    const map = new Map<string, string>()
    for (const row of rows) {
      map.set(row.header.id, String(row.revision))
    }
    return map
  })
  const record = { ctx, promise }
  persistenceRevisions = record
  const clear = (): void => {
    if (persistenceRevisions === record) persistenceRevisions = undefined
  }
  void promise.then(clear, clear)
  return promise
}

/** A cheap change signal for one session's dsh log — the live twin's event
 *  count, else the persisted artifact's revision. `null` when the host is
 *  down or the session has no records; callers fold it into mtime cache keys
 *  that would otherwise never bust for dsh-owned transcripts. */
export async function dshLogVersion(sid: string): Promise<number | string | null> {
  try {
    const live = await getLiveSession(sid)
    // `seq` is the log length by dsh's own contract — the snapshot call this
    // replaces materialized a whole transcript copy to read `.length` off it,
    // and this runs per session on every list and stats read.
    if (live) return live.seq ?? null
    // A session the dsh window drives is attached in ctx.sessions, not in
    // lucky's twin map. Its seq is the live fold dsh's projection feed just
    // moved; without this the callers below key on the flushed revision and
    // serve the pre-append fold until dsh's own flush lands.
    if (isDshHostReady()) {
      const ctx = await getDshContext()
      const attached = ctx.sessions.get(sid as never) as { seq?: number } | undefined
      if (typeof attached?.seq === 'number') return attached.seq
    }
    const memo = versionMemo.get(sid)
    if (memo && memo.until > Date.now()) return memo.value
    if (!isDshHostReady()) return null
    const ctx = await getDshContext()
    const revisions = await revisionsOf(ctx)
    const value = revisions.get(sid) ?? null
    versionMemo.set(sid, { until: Date.now() + VERSION_MEMO_MS, value })
    return value
  } catch {
    return null
  }
}

/** Current model surface → renderer rows. `null` keeps the caller on its
 *  legacy reader (host down / no dsh records). */
export async function dshSurfaceMessages(sid: string): Promise<SessionMessage[] | null> {
  const snap = await loadDshSurface(sid)
  if (!snap) return null
  const key = snap.capturedThroughSeq ?? -1
  return cachedFold(surfaceCache, sid, key, () => foldMessages(snap.events))
}

/** Append-origin transcript (every message the user ever saw, replacement
 *  originals included) → renderer rows, from the shared raw-log fold. */
export async function dshTranscriptMessages(sid: string): Promise<SessionMessage[] | null> {
  return (await transcriptFold(sid))?.messages ?? null
}

/** Trajectory-kind counts for one session — its own fold: the session list
 *  asks for the distribution alone and must not pay for the message
 *  materialization only the transcript reader needs. When the caller already
 *  holds the log version, a memo hit skips the raw-log read entirely. */
export async function dshTrajectoryKinds(
  sid: string,
  version?: number | string | null,
): Promise<TrajectoryKindCounts | null> {
  const versionKey = version === undefined || version === null ? undefined : `v:${typeof version}:${version}`
  if (versionKey !== undefined) {
    const hit = kindCache.get(sid)
    if (hit && hit.key === versionKey) return hit.value
  }
  const events = await loadDshRawLog(sid)
  if (!events) return null
  const key = versionKey ?? events.length
  const hit = kindCache.get(sid)
  if (hit && hit.key === key) return hit.value
  const value = trajectoryKindCounts(events)
  kindCache.set(sid, { key, value })
  return value
}

/** One raw-log read folded into both read models. */
async function transcriptFold(sid: string): Promise<TranscriptFold | null> {
  const events = await loadDshRawLog(sid)
  if (!events) return null
  const hit = transcriptCache.get(sid)
  if (hit && hit.key === events.length) return hit.value
  const surface: SurfaceEvent[] = events.filter(isAppendSurfaceEvent)
  const value = { messages: foldMessages(surface), kinds: trajectoryKindCounts(events) }
  transcriptCache.set(sid, { key: events.length, value })
  return value
}

/** First genuine user prompt from the dsh log (CC firstPrompt source), or
 *  `null` when the log has none / no records. */
export async function dshFirstUserPrompt(sid: string): Promise<string | null> {
  const msgs = await dshTranscriptMessages(sid)
  const first = msgs?.find(m => m.role === 'user' && m.content)
  if (!first) return null
  const text = first.content
  const line = text.split('\n')[0]?.slice(0, 50) ?? ''
  return line + (text.length > 50 ? '…' : '') || null
}
