/** Agent HTTP routes — list / inspect / spawn / delete. Backed by the
 *  in-memory agent registry (`src/agents/registry.ts`); the live2d frontend
 *  uses this to bind one window per registered agent. Chat turns go through
 *  the shared POST /api/v1/chat route (sessionId = the agent's session). */

import { Hono } from 'hono'
import { z } from 'zod'
import * as registry from '@lucky/agent/registry.js'
import {
  createSession,
  deleteSession,
  resetSession,
  getActiveSessionId,
  setSessionCwd,
  clearSessionCwd,
  setSessionTitle,
  patchSession,
  getOrCreateSession,
  listSessionsLight,
} from '@lucky/session/sessions.js'
import type { SessionConfig } from '@lucky/session'
import type { AgentListItem } from '@lucky/agent/registry.js'
import { getSessionPersona } from '@lucky/persona'
import { forgetSessionNotes } from '@lucky/memory'
import { writeAgent, deleteAgentFile, listAgentDefs, hydrateAgentFromDef } from '@lucky/bootstrap/agent-store.js'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

const log = logger('agents-route')

const app = new Hono()

app.get('/', async (c) => {
  // `main` is registered at boot by setup(); the list below reattaches
  // persisted agent defs (~/.lucky/agents/*.json) that aren't yet
  // in the in-memory registry. Defs are durably written on POST/DELETE but
  // only loaded back here — the documented lazy-load point — so without
  // this a fresh boot lists none of the user's saved agents (only main +
  // live-spawned ones). listAgentDefs is mtime-cached, so repeated listings
  // are a stat. Idempotent: skips names already registered so a live agent's
  // runtime fields (status / pendingApproval / timestamps) survive.
  const defs = await listAgentDefs()
  for (const def of defs) {
    if (!registry.getAgent(def.name)) {
      // Conversation-side fields (title / pinned / pinOrder / sortOrder / type /
      // cli / group / model) hydrate from the SESSION file — the def carries
      // only agent identity (conversation properties live on the conversation).
      // hydrateAgentFromDef also migrates legacy def values into the session facade once.
      registry.registerAgent({ ...(await hydrateAgentFromDef(def)), status: 'idle' })
    }
  }
  // Sessions without a def file (created through the chat API directly) still
  // are conversations — register a row for each so the list never drops a
  // session whose def was lost.
  const knownSessionIds = new Set(registry.listAgents().map(a => a.sessionId))
  const lightSessions = await listSessionsLight()
  const lightById = new Map(lightSessions.map(s => [s.id, s]))
  for (const s of lightSessions) {
    if (!knownSessionIds.has(s.id) && !registry.getAgent(s.id)) {
      registry.registerAgent({
        name: s.id,
        sessionId: s.id,
        type: s.type ?? 'lucky',
        cli: s.cli,
        group: s.group,
        customTitle: s.title,
        pinned: s.pinned,
        pinOrder: s.pinOrder,
        sortOrder: s.sortOrder,
        description: '',
        status: 'idle',
      })
    }
  }
  // The list renders CONVERSATIONS. Subagents (parentName set) are nested
  // workers surfaced inside their parent's message stream (teammate avatar) —
  // the conversation list never shows them as separate rows.
  const agents: AgentListItem[] = await Promise.all(
    registry
      .listAgents()
      .filter(a => !a.parentName)
      .map(async (a) => {
        // The light list already carries the cached title/cwd; reading the
        // session again here made this route fold every transcript once per
        // agent just to render the list.
        const session = lightById.get(a.sessionId)
        const persona = await getSessionPersona(a.sessionId)
        return {
          name: a.name,
          sessionId: a.sessionId,
          parentName: a.parentName,
          type: a.type ?? 'lucky',
          status: a.status,
          description: a.description,
          createdAt: a.createdAt,
          lastActiveAt: a.lastActiveAt,
          pendingApproval: a.pendingApproval,
          personaName: persona.name,
          cli: a.cli,
          group: a.group,
          customTitle: a.customTitle,
          pinned: a.pinned ?? false,
          pinOrder: a.pinOrder,
          sortOrder: a.sortOrder,
          // Session-pinned workspace (the session's pinned cwd) — the Explorer
          // column's bound root, server-side.
          cwd: session?.cwd ?? null,
          // The session's stored title (user rename) wins, then the registry's
          // hydrated title, then the agent name.
          title: session?.title || a.customTitle || a.name,
        }
      }),
  )
  return c.json({ agents })
})

app.get('/:name', (c) => {
  const a = registry.getAgent(c.req.param('name'))
  if (!a) return c.json({ error: 'not found' }, 404)
  return c.json(a)
})

const CliSpawnSpecSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
})

const CreateBody = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  model: z.string().optional(),
  parentName: z.string().optional(),
  /** Conversation type: 'lucky' (the runtime pipeline, default).
   *  Legacy 'aionrs'/'acp' values are normalized to 'lucky' on read. */
  type: z.enum(['lucky']).optional(),
  /** CLI spawn spec — required for CLI-based agents. */
  cli: CliSpawnSpecSchema.optional(),
  /** Optional group label. */
  group: z.string().max(120).optional(),
  /** Custom-agent enable toggle. Default true. */
  enabled: z.boolean().optional(),
  /** Optional. Bind the new agent to an existing session (so the agent
   *  inherits that session's history) instead of allocating a fresh one.
   *  Must not collide with a session another live agent already owns —
   *  otherwise two agents would share conversation state. */
  sessionId: z.string().optional(),
})

app.post('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as unknown
  const parsed = CreateBody.safeParse(body)
  if (!parsed.success) return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400)
  if (registry.getAgent(parsed.data.name)) return c.json({ error: 'name in use' }, 409)

  // Resolve which session this agent belongs to, in priority order:
  //   1. Explicit `sessionId` from the caller — bind to an existing
  //      session they want the new agent to inherit.
  //   2. `parentName` set + parent registered → share parent's session
  //      (sub-agent convention; the parent already knows how to talk
  //      to this name and the child's history piggy-backs on the parent).
  //   3. Otherwise → fresh session. createSession() with no id picks
  //      `randomUUID()` for us — no hand-rolled id scheme here.
  let sessionId: string
  if (parsed.data.sessionId) {
    // Bind to an existing session — ensure it exists so the conversation-field
    // patch below has a concrete session to write into.
    sessionId = parsed.data.sessionId
    await getOrCreateSession(sessionId)
  } else if (parsed.data.parentName) {
    const parent = registry.getAgent(parsed.data.parentName)
    if (!parent) return c.json({ error: `parent "${parsed.data.parentName}" not found` }, 400)
    sessionId = parent.sessionId
  } else {
    // createSession requires an id; pass a fresh UUID so each
    // independent agent gets its own session. (The id || randomUUID
    // fallback inside createSession also handles this — passing one
    // explicitly here makes the intent obvious.)
    sessionId = (await createSession(randomUUID())).id
  }

  registry.registerAgent({
    name: parsed.data.name,
    sessionId,
    parentName: parsed.data.parentName,
    type: parsed.data.type,
    cli: parsed.data.cli,
    group: parsed.data.group,
    enabled: parsed.data.enabled,
    description: parsed.data.description ?? '',
    status: 'idle',
  })
  // Conversation-side fields persist to the SESSION file (type / cli / model /
  // group are conversation properties; the session facade is the conversation entity).
  // The def file keeps only agent identity.
  const convPatch: Partial<SessionConfig> = {}
  if (parsed.data.type !== undefined) convPatch.type = parsed.data.type
  if (parsed.data.cli !== undefined) convPatch.cli = parsed.data.cli
  if (parsed.data.model) convPatch.model = parsed.data.model
  if (parsed.data.group !== undefined) convPatch.group = parsed.data.group
  if (Object.keys(convPatch).length > 0) {
    await patchSession(sessionId, convPatch).catch(() => {
      /* best-effort */
    })
  }
  // Persist the definition so the agent comes back on restart. Runtime
  // fields (status / pendingApproval / pendingCommand / timestamps)
  // stay memory-only — recomputed on load. `main` is registered in
  // bootstrap directly and never reaches this path.
  await writeAgent({
    name: parsed.data.name,
    sessionId,
    parentName: parsed.data.parentName,
    enabled: parsed.data.enabled,
    description: parsed.data.description ?? '',
  })
  return c.json({ ok: true, name: parsed.data.name, sessionId }, 201)
})

const UpdateBody = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  group: z.string().max(120).nullable().optional(),
  cli: CliSpawnSpecSchema.optional(),
  /** Conversation display title. null clears it so the derived firstPrompt
   *  shows again. The agent `name` (the registry id) is unchanged by a title
   *  edit — pass the same name. */
  customTitle: z.string().nullable().optional(),
  /** Pin to the top of the conversation list. */
  pinned: z.boolean().optional(),
  /** Pinned-section drag order. */
  pinOrder: z.number().nullable().optional(),
  /** Assistants-page listing order. */
  sortOrder: z.number().nullable().optional(),
})

/** Rename / edit an agent. The registry entry moves to the new name keeping
 *  sessionId + runtime fields (status / pendingApproval / pendingCommand);
 *  the def file is rewritten under the new name and the old file removed.
 *  `main` can't be renamed — it is hard-coded in bootstrap. Persona bindings
 *  key off sessionId, so a name change never orphans them. A title-only edit
 *  (customTitle set, name unchanged) skips the rename and just persists the
 *  display title. */
app.put('/:name', async (c) => {
  const oldName = c.req.param('name')
  const body = (await c.req.json().catch(() => null)) as unknown
  const parsed = UpdateBody.safeParse(body)
  if (!parsed.success) return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400)
  const a = registry.getAgent(oldName)
  if (!a) return c.json({ error: 'not found' }, 404)
  const nextName = parsed.data.name
  const isMain = oldName === 'main'
  // `main` can't be RENAMED (its id is hard-coded in bootstrap), but its
  // display title is a plain conversation property — a title-only edit must
  // not hit the rename guard (the frontend's setAgentCustomTitle sends
  // {name, customTitle} with name unchanged).
  if (isMain && nextName === 'main' && parsed.data.customTitle !== undefined) {
    a.customTitle = parsed.data.customTitle || undefined
    await setSessionTitle(a.sessionId, parsed.data.customTitle ?? null)
    if (parsed.data.pinned !== undefined || parsed.data.pinOrder !== undefined || parsed.data.sortOrder !== undefined) {
      await patchSession(a.sessionId, {
        ...(parsed.data.pinned !== undefined ? { pinned: parsed.data.pinned } : {}),
        ...(parsed.data.pinOrder !== undefined ? { pinOrder: parsed.data.pinOrder ?? undefined } : {}),
        ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder ?? undefined } : {}),
      })
    }
    return c.json({ ok: true, name: nextName })
  }
  if (isMain && nextName === 'main') return c.json({ error: 'cannot rename main' }, 400)
  if (nextName !== oldName && registry.getAgent(nextName)) return c.json({ error: 'name in use' }, 409)
  const customTitle = parsed.data.customTitle !== undefined ? (parsed.data.customTitle ?? undefined) : a.customTitle
  const pinned = parsed.data.pinned ?? a.pinned
  const pinOrder = parsed.data.pinOrder !== undefined ? (parsed.data.pinOrder ?? undefined) : a.pinOrder
  const sortOrder = parsed.data.sortOrder !== undefined ? (parsed.data.sortOrder ?? undefined) : a.sortOrder
  registry.unregisterAgent(oldName)
  registry.registerAgent({
    name: nextName,
    sessionId: a.sessionId,
    parentName: a.parentName,
    type: a.type,
    cli: parsed.data.cli ?? a.cli,
    group: parsed.data.group !== undefined ? (parsed.data.group ?? undefined) : a.group,
    customTitle,
    enabled: a.enabled,
    pinned,
    pinOrder,
    sortOrder,
    description: parsed.data.description ?? a.description,
    status: a.status,
  })
  registry.setPendingApproval(nextName, a.pendingApproval ?? null)
  // Agent identity persists to the def file; conversation-side fields (title /
  // pinned / pinOrder / sortOrder / group / cli) persist to the SESSION file
  // (they are conversation properties — the session facade is the conversation entity).
  await writeAgent({
    name: nextName,
    sessionId: a.sessionId,
    parentName: a.parentName,
    enabled: a.enabled,
    description: parsed.data.description ?? a.description,
  })
  if (parsed.data.customTitle !== undefined) await setSessionTitle(a.sessionId, parsed.data.customTitle ?? null)
  if (
    parsed.data.pinned !== undefined ||
    parsed.data.pinOrder !== undefined ||
    parsed.data.sortOrder !== undefined ||
    parsed.data.group !== undefined ||
    parsed.data.cli !== undefined
  ) {
    await patchSession(a.sessionId, {
      ...(parsed.data.pinned !== undefined ? { pinned: parsed.data.pinned } : {}),
      ...(parsed.data.pinOrder !== undefined ? { pinOrder: parsed.data.pinOrder ?? undefined } : {}),
      ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder ?? undefined } : {}),
      ...(parsed.data.group !== undefined ? { group: parsed.data.group ?? undefined } : {}),
      ...(parsed.data.cli !== undefined ? { cli: parsed.data.cli } : {}),
    })
  }
  if (nextName !== oldName) {
    await deleteAgentFile(oldName).catch((e: unknown) => {
      log.warn({ err: errorMessage(e), name: oldName }, 'agent file delete failed') },
    )
  }
  return c.json({ ok: true, name: nextName })
})

const CwdBody = z.object({
  /** Workspace root bound to this conversation (the session's pinned cwd). null clears
   *  the binding so tools fall back to process.cwd(). */
  cwd: z.string().nullable(),
})

/** PUT /:name/cwd — bind / clear the conversation workspace. Persisted on
 *  the session, so the Explorer column + project grouping survive restarts;
 *  the agent def file is deliberately not touched (cwd is session state,
 *  not agent state). */
app.put('/:name/cwd', async (c) => {
  const a = registry.getAgent(c.req.param('name'))
  if (!a) return c.json({ error: 'not found' }, 404)
  const parsed = CwdBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400)
  const ok =
    parsed.data.cwd === null ? await clearSessionCwd(a.sessionId) : await setSessionCwd(a.sessionId, parsed.data.cwd)
  if (!ok) return c.json({ error: 'workspace not set (unknown session or missing directory)' }, 400)
  return c.json({ ok: true, cwd: parsed.data.cwd })
})

app.delete('/:name', async (c) => {
  const name = c.req.param('name')
  if (name === 'main') return c.json({ error: 'cannot delete main' }, 400)
  const a = registry.getAgent(name)
  if (!a) return c.json({ error: 'not found' }, 404)
  // Refuse while a turn is in flight — yanking the registry entry mid-run
  // leaves an in-flight graph writing to a session that's about to be wiped.
  if (a.status === 'running') return c.json({ error: 'agent is running; stop it first' }, 409)
  const sid = a.sessionId
  registry.unregisterAgent(name)
  // Drop the persisted definition; safe to ignore failures — the
  // worst case is an orphan file, surfaced again on next boot.
  await deleteAgentFile(name).catch((e: unknown) => { log.warn({ err: errorMessage(e), name }, 'agent file delete failed') })
  // Always wipe the conversation context — session caches, memory —
  // so deleting an agent truly removes its messages (open-webui "delete chat"),
  // including when the prior guard silently skipped it. A session that is still
  // in use (shared with a surviving agent, the active pet session, or `main`)
  // can't be rm'd without yanking state out from under its other users, so it
  // is reset in place; an owned, inactive, non-main session is removed whole.
  const shared = registry.listAgents().some(x => x.sessionId === sid)
  const removable = sid !== 'main' && !shared && getActiveSessionId() !== sid
  const wipe = removable ? deleteSession(sid, 'api:agent') : resetSession(sid)
  await wipe.catch((e: unknown) => {
    log.error({ err: errorMessage(e), sid }, removable ? 'session delete failed' : 'session reset failed') },
  )
  // A session removed whole takes its own notes with it; a session reset in
  // place keeps them, because it is still the same conversation.
  if (removable) await forgetSessionNotes(sid)
  return c.json({ ok: true })
})

export default app
