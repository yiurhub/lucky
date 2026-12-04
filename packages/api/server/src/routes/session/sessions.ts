// Sessions — list / get / create / bind / delete + history + stats.
// Thin HTTP wrapper over @/services/sessions.ts — the services fold the dsh
// session log (headers + session/title events + request/header EpochHeaders),
// so this layer carries no session.json / checkpoints.db reads anymore. The
// live2d settings Sessions panel and SessionDetail modal are the primary
// consumers.

import { bus } from '@lucky/events'
import { Hono } from 'hono'
import { z } from 'zod'
import { isVisibleSession } from './visibility.js'
import { getActiveSessionId, setActiveSession } from '@lucky/session/active.js'
import type {
  MessagePage,
  SessionConfig,
  SessionListItem,
  SessionMessage,
  SessionStats,
  SessionViews,
} from '@lucky/session'
import { sessionConsole } from '../../session-console.js'
import type { AgentSessionConsoleService } from '@lucky/agent-contract'
import { forgetSessionNotes } from '@lucky/memory'
import * as persona from '@lucky/persona'
import logger from '@lucky/util-core/logger.js'

const log = logger('sessions-route')

const app = new Hono()

/** Existence without a transcript fold: the engine's id list is headers-only,
 *  while `get` replays the log (seconds on a multi-million-token session). */
async function hasSession(svc: AgentSessionConsoleService, id: string): Promise<boolean> {
  return (await svc.ids()).includes(id)
}


// List every session inlined with its stats. The stats come from dsh's own
// projections (token usage, context pressure) plus the trajectory kind counts,
// and are memoized on the dsh log's change signal — there is no
// session.json/checkpoints.db mtime to key a route cache on.
app.get('/', async (c) => {
  const active = getActiveSessionId()
  const lightMode = c.req.query('stats') === '0'
  const svc = await sessionConsole()
  const sessions = (await svc.list({ light: lightMode })) as SessionConfig[]
  // `?stats=0`: paint the list from the headers/config alone, then let the
  // panel hydrate one row at a time. The full path below replays dsh's cold
  // session logs (its cache holds five) and is what made a large library look
  // frozen; this path never observes a transcript.
  if (lightMode) {
    const bindings = await persona.listPersonaBindings()
    const rows: SessionListItem[] = sessions.map(s => ({
      ...s,
      boundPersona: bindings[s.id] ?? null,
      active: s.id === active,
      blank: false,
      contextPressure: null,
      stats: null,
      firstPrompt: '',
      title: s.title ?? s.id,
    }))
    const visible = rows.filter(s => isVisibleSession(s, bindings))
    const body = JSON.stringify({
      object: 'list' as const,
      data: visible,
      limit: visible.length,
      offset: 0,
      has_more: false,
    })
    return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
  }
  // dsh's own session views (blank bit, context pressure, token totals) —
  // observed once per session and shared: the stats below read the same
  // projections, so a second observation per row would only repeat the fold.
  const dshResults = await Promise.allSettled(
    sessions.map(s => svc.views(s.id) as Promise<SessionViews>),
  )
  const [statsResults, promptResults] = await Promise.all([
    Promise.allSettled(
      sessions.map((s, i) =>
        svc.stats(s.id, dshResults[i].status === 'fulfilled' ? dshResults[i].value : undefined) as Promise<SessionStats | null>,
      ),
    ),
    // The first prompt is the title fallback only: a titled row cannot show
    // it, and an untitled row's first user message never changes, so it is
    // read once per process instead of re-folding the transcript per poll.
    Promise.allSettled(
      sessions.map(s => (s.title ? Promise.resolve('') : svc.firstPrompt(s.id))),
    ),
  ])
  const data: SessionListItem[] = await Promise.all(
    sessions.map(async (s, i): Promise<SessionListItem> => {
      const firstPrompt = promptResults[i].status === 'fulfilled' ? promptResults[i].value : 'No prompt'
      const dshBits = dshResults[i].status === 'fulfilled' ? dshResults[i].value : null
      return {
        ...s,
        boundPersona: (await persona.getSessionPersona(s.id)).id,
        active: s.id === active,
        // Absent/unreadable blank reads stay visible (dsh's own
        // `metadata?.blank ?? false`) — a missing bit must never hide a row.
        blank: dshBits?.blank ?? false,
        // dsh's context-pressure projection — the renderer runs dsh's own
        // `contextOccupancy` over it to draw the usage ring. Null until a
        // provider reports usage and a route capacity.
        contextPressure: dshBits?.contextPressure ?? null,
        stats: statsResults[i].status === 'fulfilled' ? statsResults[i].value : null,
        firstPrompt,
        // Session title parity: the session's log title (user rename or the
        // dsh fallback derivation) wins; the derived firstPrompt is the
        // fallback for untitled sessions.
        title: s.title ?? firstPrompt,
      }
    }),
  )
  const bindings = await persona.listPersonaBindings()
  const visible = data.filter(s => isVisibleSession(s, bindings))
  // Hermes api_server.py:3278 pagination shape parity: {object:"list",
  // data, limit, offset, has_more}. `sessions` kept as a legacy key for
  // backward compat with frontend consumers that read `.sessions`.
  const body = JSON.stringify({
    object: 'list' as const,
    data: visible,
    limit: visible.length,
    offset: 0,
    has_more: false,
  })
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

// The active session id is process state, not a list fold — every window's
// first paint asks for it, so it must not replay the session logs.
app.get('/active', c => c.json({ id: getActiveSessionId() }))

// Single session detail. 404 when the session directory doesn't exist.
app.get('/:id', async (c) => {
  const svc = await sessionConsole()
  const s = (await svc.get(c.req.param('id'))) as { config: SessionConfig } | null
  if (!s) return c.json({ error: 'Session not found' }, 404)
  return c.json({
    ...s.config,
    boundPersona: (await persona.getSessionPersona(s.config.id)).id,
    active: s.config.id === getActiveSessionId(),
    // The bound model's dsh effort vocabulary (`ctx.llm.resolveModelInfo`) —
    // the console's effort control reads it from here, per switch, instead of
    // folding the session's whole transcript through `/stats` for two fields.
    reasoning: await svc.reasoning(s.config.model),
  })
})

// Full conversation from the session's dsh log. The token figures are dsh's
// own projections — the same numbers `/stats` reports, so the detail view and
// the list ring cannot disagree — and the transcript comes from the archived
// rows the detail view shows.
app.get('/:id/history', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  if (!(await hasSession(svc, id))) return c.json({ error: 'Session not found' }, 404)
  // `limit` omitted → return the full list; the checkpoint is the natural bound.
  const limitParam = c.req.query('limit')
  const limit = limitParam !== undefined ? Number(limitParam) : undefined
  const [complete, views] = await Promise.all([
    svc.archivedMessages(id, { inflate: true }) as Promise<SessionMessage[]>,
    svc.views(id) as Promise<SessionViews>,
  ])
  const totals = views.tokenUsage
  const totalTokens = totals
    ? totals.uncachedInputTokens + totals.cacheReadTokens + totals.cacheWriteTokens + totals.outputTokens
    : 0
  // Prompt-side pressure of the latest request — `/stats`.currentTokens.
  const currentTokens = views.contextPressure?.projectedTokens ?? views.contextPressure?.pressureTokens ?? 0
  // CC parity: system prompt is NOT shown in the message list (CC normalizes
  // it away in normalizeMessagesForAPI). It's only visible via /context.
  // Slice the archive to the segment AFTER the most recent compaction_summary
  // so the chat surface shows only post-compact content.
  let afterCompaction = complete
  for (let i = complete.length - 1; i >= 0; i--) {
    const row = complete[i] as { kind?: unknown; id?: unknown }
    if (row.kind === 'compaction_summary' || row.id === '__compaction_summary__') {
      afterCompaction = complete.slice(i)
      break
    }
  }
  const transcript = afterCompaction.filter(m => m.role !== 'system')
  const limited = limit !== undefined ? transcript.slice(-limit) : transcript
  const messages = limited
  return c.json({ id, count: messages.length, totalTokens, currentTokens, messages })
})

// Cursor-paged transcript window (MessageCursorPage parity) — the
// SessionDetail modal pages backward through a 1000+ message history
// instead of mounting it all at once. `/history` stays for the chat
// surfaces that read the full list.
app.get('/:id/messages', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  if (!(await hasSession(svc, id))) return c.json({ error: 'Session not found' }, 404)
  const limitParam = Number(c.req.query('limit') ?? 50)
  const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, Math.trunc(limitParam))) : 50
  const before = c.req.query('before') || undefined
  const anchor = c.req.query('anchor_message_id') || undefined
  const compact = c.req.query('content_mode') === 'compact'
  let page: {
    items: SessionMessage[]
    oldestCursor: string | null
    newestCursor: string | null
    hasMoreBefore: boolean
    hasMoreAfter: boolean
  }
  {
    page = await svc.archivedMessagePage(id, { limit, before, anchorMessageId: anchor, compact }) as typeof page
  }
  // MessageCursorPage wire shape — the service speaks camelCase, the
  // wire speaks snake_case; mapping here keeps both sides aligned.
  return c.json({
    items: page.items,
    oldest_cursor: page.oldestCursor,
    newest_cursor: page.newestCursor,
    has_more_before: page.hasMoreBefore,
    has_more_after: page.hasMoreAfter,
  } satisfies MessagePage<SessionMessage>)
})

// Single-session breakdown: model + per-role counts + real token totals
// from the dsh transcript fold. `historical: true` sums across every logged
// turn so totals survive compaction. Shares `computeSessionStats` with list —
// the detail modal + agents header read this on every open.
app.get('/:id/stats', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  const session = (await svc.get(id)) as { config: SessionConfig } | null
  if (!session) return c.json({ error: 'Session not found' }, 404)
  const [stats, views] = await Promise.all([
    svc.stats(id) as Promise<SessionStats | null>,
    (svc.views(id) as Promise<SessionViews>).catch(() => null),
  ])
  // dsh per-model reasoning metadata for the bound model — the console
  // effort slider's stop list (null when the model resolves none).
  const reasoning = await svc.reasoning(session.config.model)
  return c.json({ ...(stats ?? {}), contextPressure: views?.contextPressure ?? null, reasoning })
})

// Single-session usage endpoint returning cost, tokens, context window fill %, and model.
// Historical totals survive compaction. Cached per-session.
app.get('/:id/usage', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  const stats = await svc.stats(id) as SessionStats | null
  if (!stats) return c.json({ error: 'Session not found' }, 404)
  return c.json({
    cost: stats.cost ?? 0,
    tokens: {
      input: stats.tokensByRole.input,
      output: stats.tokensByRole.output,
      cacheRead: stats.cacheRead,
      cacheWrite: stats.cacheWrite,
    },
    contextWindowFillPct: stats.usage,
    model: stats.modelId,
  })
})

// Create a new session. Empty body → uuid-keyed session with defaults.
const CreateSchema = z.object({
  id: z.string().optional(),
  persona: z.string().optional(),
  model: z.string().optional(),
  // Session working directory (Hermes `session.create` cwd parity). The
  // frontend pins the project dir so every turn + scheduled run anchors to it.
  cwd: z.string().optional(),
})
app.post('/', async (c) => {
  const raw = (await c.req.json().catch(() => ({}))) as unknown
  const parsed = CreateSchema.safeParse(raw)
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }
  const svc = await sessionConsole()
  // An id dsh archived is SPENT: dsh's delete has no inverse, its own surfaces
  // never list the id again, and its create adopts the existing log rather than
  // minting a second one — so creating it here would answer 201 with a session
  // neither list shows. Refuse, and say which id and why.
  if (parsed.data.id && (await svc.isDeleted(parsed.data.id))) {
    return c.json(
      { error: `会话 ID「${parsed.data.id}」已被删除（dsh 归档，且归档没有逆操作），换一个 ID` },
      409,
    )
  }
  const cfg = await svc.create({
    id: parsed.data.id ?? '',
    persona: parsed.data.persona,
    model: parsed.data.model,
    cwd: parsed.data.cwd,
  }) as SessionConfig
  return c.json(cfg, 201)
})

// Switch the active session. Downstream (agent runtime, Live2D watcher)
// reacts to the active-session change.
app.post('/:id/bind', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  if (!(await hasSession(svc, id))) return c.json({ error: 'Session not found' }, 404)
  setActiveSession(id)
  log.info({ sessionId: id }, 'session bound')
  // Announced, not just stored: every window resolves the active session from
  // the backend, so the bus is what tells them it moved.
  bus.emit('session:active-changed', { sessionId: id })
  // Warm the row the sessions page paints first. The boot prewarm ran before
  // the desktop bound its session, so the active id was still empty there.
  void svc.views(id)
    .then(views => svc.stats(id, views))
    .catch(() => undefined)
  return c.json({ ok: true, activeId: id })
})

/** Read the persona currently bound to a session. Mirrors the live2d
 *  settings panel's `personas:current` IPC, so the renderer can drop
 *  its main-process disk reader and go through one HTTP path. Returns
 *  the full Persona record (not just the id) so the renderer gets the
 *  live2d_config + display name in one round-trip — the IPC handler on
 *  the live2d side used to resolve the id a second time and raced with
 *  persona mutations. */
app.get('/:id/persona', async (c) => {
  const id = c.req.param('id')
  const p = await persona.getSessionPersona(id)
  return c.json({ sessionId: id, persona: p })
})

/** Rebind the persona on a session WITHOUT changing the active session.
 *  Chat input keeps talking to the same sessionId; only the persona flips. */
const BindPersonaSchema = z.object({ persona: z.string().min(1) })
app.post('/:id/persona', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  if (!(await hasSession(svc, id))) return c.json({ error: 'Session not found' }, 404)
  const parsed = BindPersonaSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const ok = await persona.setSessionPersona(id, parsed.data.persona)
  if (!ok) return c.json({ error: `Persona "${parsed.data.persona}" not found` }, 404)
  log.info({ sessionId: id, persona: parsed.data.persona }, 'session persona bound')
  return c.json({ ok: true, sessionId: id, persona: parsed.data.persona })
})

// Remove a session directory. Destructive — callers must confirm.
// No id is exempt: dsh's delete is one archive for every session, and the
// default seat is not a different kind of session — the boot materializes
// `main` only while it has not been deleted.
app.delete('/:id', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  const ok = await svc.remove(id, 'api:sessions')
  if (!ok) return c.json({ error: 'Session not found' }, 404)
  // The session's own notes go with it. dsh announces a disposal only for a
  // session it had attached, so a cold one would otherwise keep its notes.
  await forgetSessionNotes(id)
  return c.json({ ok: true })
})

// Set the per-session model. Takes effect on the next invoke (the in-flight
// LLM call, if any, finishes with the old model). The model must be a concrete
// route — dsh's selection is durable and append-only, and the global default
// (config.defaults.model.primary) is a separate setting.
const SetModelSchema = z.object({ modelId: z.string().min(1) })
app.put('/:id/model', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  if (!(await hasSession(svc, id))) return c.json({ error: 'Session not found' }, 404)
  const parsed = SetModelSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const ok = await svc.setModel(id, parsed.data.modelId)
  if (!ok) return c.json({ error: 'Failed to set model' }, 500)
  log.info({ sessionId: id, modelId: parsed.data.modelId }, 'session model set')
  return c.json({ ok: true, sessionId: id, modelId: parsed.data.modelId })
})

// Set the per-session reasoning effort. Takes effect on the next invoke (the
// in-flight LLM call, if any, finishes with the old effort). "auto" clears the
// override so the model default applies; any other id is validated against
// the bound model's dsh reasoning vocabulary (stats.reasoning.efforts) on the
// dsh side — an unsupported id fails the write.
const SetEffortSchema = z.object({ effort: z.string().min(1).max(64) })
app.put('/:id/effort', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  if (!(await hasSession(svc, id))) return c.json({ error: 'Session not found' }, 404)
  const parsed = SetEffortSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const ok = await svc.setEffort(id, parsed.data.effort)
  if (!ok) return c.json({ error: 'Failed to set effort' }, 500)
  log.info({ sessionId: id, effort: parsed.data.effort }, 'session effort set')
  return c.json({ ok: true, sessionId: id, effort: parsed.data.effort })
})

// Drop the session's caches; the dsh log is left intact. The session row
// (id / persona / model / timestamps) is kept.
app.post('/:id/reset', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  const ok = await svc.reset(id)
  if (!ok) return c.json({ error: 'Session not found' }, 404)
  log.info({ sessionId: id }, 'session reset')
  return c.json({ ok: true })
})

// Delete one message. Not supported: the dsh log is append-only, so the store
// returns false and the route reports `ok: false`. The frontend's message id is
// the session log's message id (backend-assigned).
app.delete('/:id/messages/:msgId', async (c) => {
  const id = c.req.param('id')
  const msgId = c.req.param('msgId')
  const svc = await sessionConsole()
  if (!(await hasSession(svc, id))) return c.json({ error: 'Session not found' }, 404)
  const ok = await svc.deleteMessage(id, msgId)
  return c.json({ ok })
})

// Truncate the session at a message (inclusive) — the regenerate / edit-resend
// primitive. Not supported for the same append-only reason as the delete path;
// callers re-send the edited text as a fresh turn once it lands.
const TruncateSchema = z.object({ fromMessageId: z.string() })
app.post('/:id/truncate', async (c) => {
  const id = c.req.param('id')
  const svc = await sessionConsole()
  if (!(await hasSession(svc, id))) return c.json({ error: 'Session not found' }, 404)
  const parsed = TruncateSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const ok = await svc.truncateFromMessage(id, parsed.data.fromMessageId)
  return c.json({ ok })
})

// Replace one message's content in place (no rerun) — the edit "Save" path.
// Not supported: same append-only constraint, the store returns false.
const ReplaceMessageSchema = z.object({ content: z.string() })
app.put('/:id/messages/:msgId', async (c) => {
  const id = c.req.param('id')
  const msgId = c.req.param('msgId')
  const svc = await sessionConsole()
  if (!(await hasSession(svc, id))) return c.json({ error: 'Session not found' }, 404)
  const parsed = ReplaceMessageSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  const ok = await svc.replaceMessage(id, msgId, parsed.data.content)
  return c.json({ ok })
})

export default app
