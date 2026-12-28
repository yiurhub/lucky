/** Session and agent methods on the provider-layer RPC surface. Session
 *  handlers read the engine-neutral session console seam; agent handlers
 *  project lucky's registry and persisted agent defs. */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { bus } from '@lucky/events'
import { getActiveSessionId, setActiveSession } from '@lucky/session/active.js'
import type {
  MessagePage,
  SessionConfig,
  SessionListItem,
  SessionMessage,
  SessionStats,
  SessionViews,
} from '@lucky/session'
import type { AgentSessionConsoleService } from '@lucky/agent-contract'
import * as registry from '@lucky/agent/registry.js'
import type { AgentListItem } from '@lucky/agent/registry.js'
import { forgetSessionNotes } from '@lucky/memory'
import * as persona from '@lucky/persona'
import { getSessionPersona } from '@lucky/persona'
import { writeAgent, deleteAgentFile, listAgentDefs, isSafeAgentName } from '@lucky/bootstrap/agent-store.js'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { sessionConsole } from '@lucky/api-server/session-console.js'
import { isVisibleSession } from './visibility.js'

type Handler = (input: Record<string, unknown>) => unknown

const sessionLog = logger('sessions-route')
const agentLog = logger('agents-route')

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Existence without a transcript fold: the engine's id list is headers-only,
 *  while `get` replays the log (seconds on a multi-million-token session). */
async function hasSession(svc: AgentSessionConsoleService, id: string): Promise<boolean> {
  return (await svc.ids()).includes(id)
}

const CreateSchema = z.object({
  id: z.string().optional(),
  persona: z.string().optional(),
  model: z.string().optional(),
  cwd: z.string().optional(),
})

const BindPersonaSchema = z.object({ persona: z.string().min(1) })
const SetModelSchema = z.object({ modelId: z.string().min(1) })
const SetEffortSchema = z.object({ effort: z.string().min(1).max(64) })
const TruncateSchema = z.object({ fromMessageId: z.string() })
const ReplaceMessageSchema = z.object({ content: z.string() })

const sessionMethods: Record<string, Handler> = {
  // List every session inlined with its stats. The stats come from dsh's own
  // projections (token usage, context pressure) plus the trajectory kind counts,
  // and are memoized on the dsh log's change signal. `stats=0` paints the list
  // from the headers/config alone; the full path replays dsh's cold logs.
  async list(input) {
    const active = getActiveSessionId()
    const lightMode = input.stats === '0' || input.stats === 0 || input.stats === false
    const svc = await sessionConsole()
    const sessions = (await svc.list({ light: lightMode })) as SessionConfig[]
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
      return { object: 'list' as const, data: visible, limit: visible.length, offset: 0, has_more: false }
    }
    // dsh's own session views (blank bit, context pressure, token totals) —
    // observed once per session and shared: the stats below read the same
    // projections, so a second observation per row would only repeat the fold.
    const bindingsPromise = persona.listPersonaBindings()
    const personaIdsPromise = bindingsPromise.then(bindings =>
      persona.getSessionPersonaIds(sessions.map(s => s.id), bindings),
    )
    const dshResults = await Promise.allSettled(
      sessions.map(s => svc.views(s.id) as Promise<SessionViews>),
    )
    const [statsResults, promptResults, bindings, personaIds] = await Promise.all([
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
      bindingsPromise,
      personaIdsPromise,
    ])
    const data: SessionListItem[] = sessions.map((s, i): SessionListItem => {
      const firstPrompt = promptResults[i].status === 'fulfilled' ? promptResults[i].value : 'No prompt'
      const dshBits = dshResults[i].status === 'fulfilled' ? dshResults[i].value : null
      return {
        ...s,
        boundPersona: personaIds[i] ?? 'lucky',
        active: s.id === active,
        // Absent/unreadable blank reads stay visible — a missing bit must
        // never hide a row.
        blank: dshBits?.blank ?? false,
        contextPressure: dshBits?.contextPressure ?? null,
        stats: statsResults[i].status === 'fulfilled' ? statsResults[i].value : null,
        firstPrompt,
        title: s.title ?? firstPrompt,
      }
    })
    const visible = data.filter(s => isVisibleSession(s, bindings))
    return { object: 'list' as const, data: visible, limit: visible.length, offset: 0, has_more: false }
  },

  // The active session id is process state, not a list fold — every window's
  // first paint asks for it, so it must not replay the session logs.
  active() {
    return { id: getActiveSessionId() }
  },

  // Single session detail; throws when the session doesn't exist.
  async get(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    const s = (await svc.get(id)) as { config: SessionConfig } | null
    if (!s) throw new Error('Session not found')
    return {
      ...s.config,
      boundPersona: (await persona.getSessionPersona(s.config.id)).id,
      active: s.config.id === getActiveSessionId(),
      // The bound model's dsh effort vocabulary — the console's effort control
      // reads it from here instead of folding the transcript for two fields.
      reasoning: await svc.reasoning(s.config.model),
    }
  },

  // Full conversation from the session's dsh log. The token figures are dsh's
  // own projections — the same numbers `stats` reports.
  async history(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    if (!(await hasSession(svc, id))) throw new Error('Session not found')
    // `limit` omitted → return the full list; the full transcript is the natural bound.
    const limit = input.limit !== undefined && input.limit !== null ? Number(input.limit) : undefined
    const [complete, views] = await Promise.all([
      svc.archivedMessages(id, { inflate: true }) as Promise<SessionMessage[]>,
      svc.views(id) as Promise<SessionViews>,
    ])
    const totals = views.tokenUsage
    const totalTokens = totals
      ? totals.uncachedInputTokens + totals.cacheReadTokens + totals.cacheWriteTokens + totals.outputTokens
      : 0
    // Prompt-side pressure of the latest request — `stats`.currentTokens.
    const currentTokens = views.contextPressure?.projectedTokens ?? views.contextPressure?.pressureTokens ?? 0
    // CC parity: system prompt is NOT shown in the message list.
    const transcript = complete.filter(m => m.role !== 'system')
    const messages = limit !== undefined ? transcript.slice(-limit) : transcript
    return { id, count: messages.length, totalTokens, currentTokens, messages }
  },

  // Cursor-paged transcript window (MessageCursorPage parity).
  async messages(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    if (!(await hasSession(svc, id))) throw new Error('Session not found')
    const limitParam = Number(input.limit ?? 50)
    const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, Math.trunc(limitParam))) : 50
    const before = typeof input.before === 'string' && input.before !== '' ? input.before : undefined
    const anchor = typeof input.anchorMessageId === 'string' && input.anchorMessageId !== '' ? input.anchorMessageId : undefined
    const compact = input.contentMode === 'compact'
    const page = await svc.archivedMessagePage(id, { limit, before, anchorMessageId: anchor, compact }) as {
      items: SessionMessage[]
      oldestCursor: string | null
      newestCursor: string | null
      hasMoreBefore: boolean
      hasMoreAfter: boolean
    }
    // MessageCursorPage wire shape — the service speaks camelCase, the
    // wire speaks snake_case.
    return {
      items: page.items,
      oldest_cursor: page.oldestCursor,
      newest_cursor: page.newestCursor,
      has_more_before: page.hasMoreBefore,
      has_more_after: page.hasMoreAfter,
    } satisfies MessagePage<SessionMessage>
  },

  // Single-session breakdown: model + per-role counts + token totals from the
  // dsh transcript fold.
  async stats(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    const session = (await svc.get(id)) as { config: SessionConfig } | null
    if (!session) throw new Error('Session not found')
    const [stats, views] = await Promise.all([
      svc.stats(id) as Promise<SessionStats | null>,
      (svc.views(id) as Promise<SessionViews>).catch(() => null),
    ])
    // dsh per-model reasoning metadata for the bound model — the console
    // effort slider's stop list (null when the model resolves none).
    const reasoning = await svc.reasoning(session.config.model)
    return { ...(stats ?? {}), contextPressure: views?.contextPressure ?? null, reasoning }
  },

  // Single-session usage endpoint returning cost, tokens, context window fill %, and model.
  async usage(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    const stats = await svc.stats(id) as SessionStats | null
    if (!stats) throw new Error('Session not found')
    return {
      cost: stats.cost ?? 0,
      tokens: {
        input: stats.tokensByRole.input,
        output: stats.tokensByRole.output,
        cacheRead: stats.cacheRead,
        cacheWrite: stats.cacheWrite,
      },
      contextWindowFillPct: stats.usage,
      model: stats.modelId,
    }
  },

  // Create a new session. Empty body → uuid-keyed session with defaults.
  async create(input) {
    const parsed = CreateSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const svc = await sessionConsole()
    // An id dsh archived is SPENT: dsh's delete has no inverse, and its create
    // adopts the existing log rather than minting a second one — so creating
    // it here would answer with a session neither list shows.
    if (parsed.data.id && (await svc.isDeleted(parsed.data.id))) {
      throw new Error(`会话 ID「${parsed.data.id}」已被删除（dsh 归档，且归档没有逆操作），换一个 ID`)
    }
    return await svc.create({
      id: parsed.data.id ?? '',
      persona: parsed.data.persona,
      model: parsed.data.model,
      cwd: parsed.data.cwd,
    })
  },

  // Switch the active session. Downstream (agent runtime, Live2D watcher)
  // reacts to the active-session change.
  async bind(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    if (!(await hasSession(svc, id))) throw new Error('Session not found')
    setActiveSession(id)
    sessionLog.info({ sessionId: id }, 'session bound')
    // Announced, not just stored: every window resolves the active session from
    // the backend, so the bus is what tells them it moved.
    bus.emit('session:active-changed', { sessionId: id })
    // Warm the row the sessions page paints first. The boot prewarm ran before
    // the desktop bound its session, so the active id was still empty there.
    void svc.views(id)
      .then(views => svc.stats(id, views))
      .catch(() => undefined)
    return { ok: true, activeId: id }
  },

  // Read the persona currently bound to a session. Returns the full Persona
  // record (not just the id) so the renderer gets live2d_config + display name
  // in one round-trip.
  async getPersona(input) {
    const id = str(input.id)
    const p = await persona.getSessionPersona(id)
    return { sessionId: id, persona: p }
  },

  // Rebind the persona on a session WITHOUT changing the active session.
  async setPersona(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    if (!(await hasSession(svc, id))) throw new Error('Session not found')
    const parsed = BindPersonaSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const ok = await persona.setSessionPersona(id, parsed.data.persona)
    if (!ok) throw new Error(`Persona "${parsed.data.persona}" not found`)
    sessionLog.info({ sessionId: id, persona: parsed.data.persona }, 'session persona bound')
    return { ok: true, sessionId: id, persona: parsed.data.persona }
  },

  // Remove a session directory. Destructive — callers must confirm.
  async delete(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    const ok = await svc.remove(id, 'api:sessions')
    if (!ok) throw new Error('Session not found')
    // The session's own notes go with it. dsh announces a disposal only for a
    // session it had attached, so a cold one would otherwise keep its notes.
    await forgetSessionNotes(id)
    return { ok: true }
  },

  // Set the per-session model. Takes effect on the next invoke.
  async setModel(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    if (!(await hasSession(svc, id))) throw new Error('Session not found')
    const parsed = SetModelSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const ok = await svc.setModel(id, parsed.data.modelId)
    if (!ok) throw new Error('Failed to set model')
    sessionLog.info({ sessionId: id, modelId: parsed.data.modelId }, 'session model set')
    return { ok: true, sessionId: id, modelId: parsed.data.modelId }
  },

  // Set the per-session reasoning effort. Takes effect on the next invoke.
  // "auto" clears the override; any other id is validated against the bound
  // model's dsh reasoning vocabulary on the dsh side.
  async setEffort(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    if (!(await hasSession(svc, id))) throw new Error('Session not found')
    const parsed = SetEffortSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const ok = await svc.setEffort(id, parsed.data.effort)
    if (!ok) throw new Error('Failed to set effort')
    sessionLog.info({ sessionId: id, effort: parsed.data.effort }, 'session effort set')
    return { ok: true, sessionId: id, effort: parsed.data.effort }
  },

  // Drop the session's caches; the dsh log is left intact.
  async reset(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    const ok = await svc.reset(id)
    if (!ok) throw new Error('Session not found')
    sessionLog.info({ sessionId: id }, 'session reset')
    return { ok: true }
  },

  // Delete one message. Not supported: the dsh log is append-only, so the store
  // returns false and the handler reports `ok: false`.
  async deleteMessage(input) {
    const id = str(input.id)
    const msgId = str(input.msgId)
    const svc = await sessionConsole()
    if (!(await hasSession(svc, id))) throw new Error('Session not found')
    const ok = await svc.deleteMessage(id, msgId)
    return { ok }
  },

  // Truncate the session at a message (inclusive) — the regenerate / edit-resend
  // primitive. Not supported for the same append-only reason as delete.
  async truncate(input) {
    const id = str(input.id)
    const svc = await sessionConsole()
    if (!(await hasSession(svc, id))) throw new Error('Session not found')
    const parsed = TruncateSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const ok = await svc.truncateFromMessage(id, parsed.data.fromMessageId)
    return { ok }
  },

  // Replace one message's content in place (no rerun) — the edit "Save" path.
  async replaceMessage(input) {
    const id = str(input.id)
    const msgId = str(input.msgId)
    const svc = await sessionConsole()
    if (!(await hasSession(svc, id))) throw new Error('Session not found')
    const parsed = ReplaceMessageSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const ok = await svc.replaceMessage(id, msgId, parsed.data.content)
    return { ok }
  },
}

const CreateBody = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  model: z.string().optional(),
  parentName: z.string().optional(),
  /** Optional. Bind the new agent to an existing session (so the agent
   *  inherits that session's history) instead of allocating a fresh one. */
  sessionId: z.string().optional(),
})

const UpdateBody = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  /** Conversation display title. null clears it so the derived firstPrompt
   *  shows again. */
  customTitle: z.string().nullable().optional(),
})

const CwdBody = z.object({
  /** Workspace root bound to this conversation (the session's pinned cwd).
   *  null clears the binding so tools fall back to process.cwd(). */
  cwd: z.string().nullable(),
})

const agentMethods: Record<string, Handler> = {
  async list() {
    // `main` is registered at boot by setup(); the list below reattaches
    // persisted agent defs (~/.lucky/agents/*.json) that aren't yet in the
    // in-memory registry. Idempotent: skips names already registered so a
    // live agent's runtime fields survive.
    const svc = await sessionConsole()
    const lightSessions = (await svc.list({ light: true })) as SessionConfig[]
    const lightById = new Map(lightSessions.map(s => [s.id, s]))
    const defs = await listAgentDefs()
    for (const def of defs) {
      if (!registry.getAgent(def.name)) {
        registry.registerAgent({ ...def, status: 'idle' })
      }
    }
    // Sessions without a def file (created through the chat API directly) still
    // are conversations — register a row for each so the list never drops a
    // session whose def was lost.
    const knownSessionIds = new Set(registry.listAgents().map(a => a.sessionId))
    for (const s of lightSessions) {
      if (!knownSessionIds.has(s.id) && !registry.getAgent(s.id)) {
        registry.registerAgent({
          name: s.id,
          sessionId: s.id,
          customTitle: s.title,
          description: '',
          status: 'idle',
        })
      }
    }
    // The list renders CONVERSATIONS. Subagents (parentName set) are nested
    // workers surfaced inside their parent's message stream.
    const agents: AgentListItem[] = await Promise.all(
      registry
        .listAgents()
        .filter(a => !a.parentName)
        .map(async (a) => {
          const session = lightById.get(a.sessionId)
          const persona = await getSessionPersona(a.sessionId)
          return {
            name: a.name,
            sessionId: a.sessionId,
            parentName: a.parentName,
            status: a.status,
            description: a.description,
            createdAt: a.createdAt,
            lastActiveAt: a.lastActiveAt,
            personaName: persona.name,
            customTitle: a.customTitle,
            // Session-pinned workspace (the session's pinned cwd).
            cwd: session?.cwd ?? null,
            // The session's stored title (user rename) wins, then the registry's
            // hydrated title, then the agent name.
            title: session?.title || a.customTitle || a.name,
          }
        }),
    )
    return { agents }
  },

  get(input) {
    const a = registry.getAgent(str(input.name))
    if (!a) throw new Error('not found')
    return a
  },

  async create(input) {
    const parsed = CreateBody.safeParse(input)
    if (!parsed.success) throw new Error('invalid body')
    if (!isSafeAgentName(parsed.data.name)) throw new Error('invalid agent name')
    if (registry.getAgent(parsed.data.name)) throw new Error('name in use')
    // Resolve the session in priority order: explicit `sessionId`, then the
    // parent's session (sub-agent convention), else a fresh session.
    const svc = await sessionConsole()
    let sessionId: string
    if (parsed.data.sessionId) {
      sessionId = parsed.data.sessionId
      await svc.getOrCreate(sessionId)
    } else if (parsed.data.parentName) {
      const parent = registry.getAgent(parsed.data.parentName)
      if (!parent) throw new Error(`parent "${parsed.data.parentName}" not found`)
      sessionId = parent.sessionId
    } else {
      sessionId = ((await svc.create({ id: randomUUID() })) as SessionConfig).id
    }
    registry.registerAgent({
      name: parsed.data.name,
      sessionId,
      parentName: parsed.data.parentName,
      description: parsed.data.description ?? '',
      status: 'idle',
    })
    if (parsed.data.model) {
      await svc.patch(sessionId, { model: parsed.data.model }).catch(() => {
        /* best-effort */
      })
    }
    // Persist the definition so the agent comes back on restart.
    await writeAgent({
      name: parsed.data.name,
      sessionId,
      parentName: parsed.data.parentName,
      description: parsed.data.description ?? '',
    })
    return { ok: true, name: parsed.data.name, sessionId }
  },

  // Rename / edit an agent. `name` is the current agent, `body` the edit.
  // `main` can't be renamed, but a title-only edit bypasses the rename guard.
  async update(input) {
    const oldName = str(input.name)
    const svc = await sessionConsole()
    const parsed = UpdateBody.safeParse(input.body)
    if (!parsed.success) throw new Error('invalid body')
    const a = registry.getAgent(oldName)
    if (!a) throw new Error('not found')
    const nextName = parsed.data.name
    if (!isSafeAgentName(nextName)) throw new Error('invalid agent name')
    const isMain = oldName === 'main'
    if (isMain && nextName === 'main' && parsed.data.customTitle !== undefined) {
      a.customTitle = parsed.data.customTitle || undefined
      await svc.setTitle(a.sessionId, parsed.data.customTitle ?? null)
      return { ok: true, name: nextName }
    }
    if (isMain && nextName === 'main') throw new Error('cannot rename main')
    if (nextName !== oldName && registry.getAgent(nextName)) throw new Error('name in use')
    const customTitle = parsed.data.customTitle !== undefined ? (parsed.data.customTitle ?? undefined) : a.customTitle
    registry.unregisterAgent(oldName)
    registry.registerAgent({
      name: nextName,
      sessionId: a.sessionId,
      parentName: a.parentName,
      customTitle,
      description: parsed.data.description ?? a.description,
      status: a.status,
    })
    await writeAgent({
      name: nextName,
      sessionId: a.sessionId,
      parentName: a.parentName,
      description: parsed.data.description ?? a.description,
    })
    if (parsed.data.customTitle !== undefined) await svc.setTitle(a.sessionId, parsed.data.customTitle ?? null)
    if (nextName !== oldName) {
      await deleteAgentFile(oldName).catch((e: unknown) => {
        agentLog.warn({ err: errorMessage(e), name: oldName }, 'agent file delete failed')
      })
    }
    return { ok: true, name: nextName }
  },

  // Bind / clear the conversation workspace. Persisted on the session.
  async setCwd(input) {
    const a = registry.getAgent(str(input.name))
    if (!a) throw new Error('not found')
    const parsed = CwdBody.safeParse(input)
    if (!parsed.success) throw new Error('invalid body')
    const svc = await sessionConsole()
    const ok =
      parsed.data.cwd === null ? await svc.clearCwd(a.sessionId) : await svc.setCwd(a.sessionId, parsed.data.cwd)
    if (!ok) throw new Error('workspace not set (unknown session or missing directory)')
    return { ok: true, cwd: parsed.data.cwd }
  },

  async delete(input) {
    const name = str(input.name)
    if (name === 'main') throw new Error('cannot delete main')
    const a = registry.getAgent(name)
    if (!a) throw new Error('not found')
    // Refuse while a turn is in flight — yanking the registry entry mid-run
    // leaves an in-flight graph writing to a session that's about to be wiped.
    if (a.status === 'running') throw new Error('agent is running; stop it first')
    const sid = a.sessionId
    registry.unregisterAgent(name)
    await deleteAgentFile(name).catch((e: unknown) => { agentLog.warn({ err: errorMessage(e), name }, 'agent file delete failed') })
    // Always wipe the conversation context — session caches, memory — so
    // deleting an agent truly removes its messages. A session still shared
    // (another agent, the active pet session, or `main`) is reset in place;
    // an owned, inactive, non-main session is removed whole.
    const svc = await sessionConsole()
    const shared = registry.listAgents().some(x => x.sessionId === sid)
    const removable = sid !== 'main' && !shared && getActiveSessionId() !== sid
    const wipe = removable ? svc.remove(sid, 'api:agent') : svc.reset(sid)
    const wiped = await wipe.then(
      ok => ok,
      (e: unknown) => {
        agentLog.error({ err: errorMessage(e), sid }, removable ? 'session delete failed' : 'session reset failed')
        return false
      },
    )
    // A session removed whole takes its own notes with it — only once the
    // remove landed; a reset in place (or a failed remove) keeps them, because
    // the conversation is still there.
    if (removable && wiped) await forgetSessionNotes(sid)
    return { ok: true }
  },
}

export const handlers: Record<string, Handler> = {
  ...Object.fromEntries(Object.entries(sessionMethods).map(([k, v]) => [`sessions.${k}`, v])),
  ...Object.fromEntries(Object.entries(agentMethods).map(([k, v]) => [`agents.${k}`, v])),
}
