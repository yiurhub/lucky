/** Provider-layer handlers for the org domain: persona lifecycle, the permission
 *  rules/presets, the memory graph, and the messaging gateway console. The
 *  transport-only protocols (avatar bytes, webhooks, Feishu callback) stay in
 *  routes/org. */
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { AgentGatewayService, AgentPermissionsService, AgentSessionHandle } from '@lucky/agent-contract'
import { getAgentContext, getAgentRuntimeInfo, getAgentTurns, isAgentRuntimeReady } from '@lucky/agent-runtime'
import { dispatch, EVENTS } from '@lucky/events'
import { getLuckyDir } from '@lucky/home-paths'
import {
  buildMemoryLayers,
  distillPrompt,
  entriesChars,
  ENTRY_LIMITS,
  knowledgeGraph,
  parseDistilled,
  readDistilled,
  readEntries,
  searchMemoryLayers,
  writeDistilled,
  type DistilledMemory,
  type KnowledgeGraph,
} from '@lucky/memory'
import { loadPermissions, matchPermissionPattern, writePermissions } from '@lucky/permissions'
import * as persona from '@lucky/persona'
import { getGlobalDefaultModel } from '@lucky/providers'
import { getActiveSessionId } from '@lucky/session/active.js'
import type { PersonaCard } from '@lucky/settings'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('org-rpc')

type Handler = (input: Record<string, unknown>) => unknown

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const PERSONAS_DIR = join(getLuckyDir(), 'characters')

/** Avatar presence + content version (file mtime) so clients can render the
 *  avatar route with a cache-busting query that changes on every write. */
async function avatarInfo(id: string): Promise<{ hasAvatar: boolean; avatarVersion?: number }> {
  const info = await stat(join(PERSONAS_DIR, id, 'avatar.png')).catch(() => null)
  return info === null ? { hasAvatar: false } : { hasAvatar: true, avatarVersion: Math.round(info.mtimeMs) }
}

// ── Personas ───────────────────────────────────────────────────────

const ClickActionSchema = z.object({
  expressions: z.array(z.string()).optional(),
  params: z.array(z.string()).optional(),
  value: z.number().optional(),
  durationMs: z.number().int().nonnegative().optional(),
})

const Live2DConfigSchema = z
  .object({
    expressions: z.union([z.array(z.string()), z.record(z.string(), z.array(z.string()))]).optional(),
    idleMotionGroups: z.array(z.string()).optional(),
    clickActions: z.record(z.string(), ClickActionSchema).optional(),
    idleTriggerMs: z.number().int().positive().optional(),
    lipSyncParam: z.string().optional(),
  })
  .optional()

const CreateSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'id must be kebab-case'),
  name: z.string().min(1),
  character: z.string().optional(),
  voice: z.string().optional(),
  ttsEngine: z.string().optional(),
  ttsVoice: z.string().optional(),
  traits: z.array(z.string()).optional(),
  backstory: z.string().optional(),
  emotionVector: z.array(z.string()).optional(),
  live2d_model: z.string().optional(),
  live2d_config: Live2DConfigSchema,
  avatar: z.string().optional(),
})

const UpdateSchema = z.object({
  name: z.string().min(1),
  character: z.string().optional(),
  voice: z.string().optional(),
  ttsEngine: z.string().optional(),
  ttsVoice: z.string().optional(),
  traits: z.array(z.string()).optional(),
  backstory: z.string().optional(),
  emotionVector: z.array(z.string()).optional(),
  live2d_model: z.string().optional(),
  live2d_config: Live2DConfigSchema,
  avatar: z.string().optional(),
})

const personaMethods: Record<string, Handler> = {
  async list() {
    // Seed the built-in persona + its bundled pixel avatar before listing, so a
    // fresh install (or one missing avatar.png) shows the default card on the
    // very first panel/pet read instead of waiting for a getPersona hit.
    await persona.ensureDefaultPersona()
    const personas = await persona.listPersonas()
    // `hasAvatar` rides the row so the client can point an <img> at the avatar
    // route without probing it — and can keep its own placeholder when none.
    return {
      personas: await Promise.all(
        personas.map(async p => ({ ...p, ...(await avatarInfo(p.id)) })),
      ),
    }
  },
  async create(input) {
    const parsed = CreateSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const data = parsed.data
    if (await persona.getPersona(data.id)) throw new Error(`persona already exists: ${data.id}`)
    const existing = await persona.getPersona(data.id)
    await persona.writePersona({ ...(existing ?? {}), ...data, id: data.id } as Parameters<
      typeof persona.writePersona
    >[0])
    log.info({ id: data.id }, 'persona created')
    const created = await persona.getPersona(data.id)
    return { ok: true, id: data.id, persona: created ? { ...created, ...(await avatarInfo(data.id)) } : created }
  },
  async update(input) {
    const id = str(input.id)
    if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) throw new Error('Invalid id')
    const existing = await persona.getPersona(id)
    if (!existing) throw new Error('Persona not found')
    const parsed = UpdateSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid request')
    const data = parsed.data
    await persona.writePersona({ ...existing, ...data, id } as Parameters<typeof persona.writePersona>[0])
    log.info({ id }, 'persona updated')
    const updated = await persona.getPersona(id)
    return { ok: true, id, persona: updated ? { ...updated, ...(await avatarInfo(id)) } : updated }
  },
  async setAvatar(input) {
    const id = str(input.id)
    if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) throw new Error('Invalid id')
    const existing = await persona.getPersona(id)
    if (!existing) throw new Error('Persona not found')
    const dataUrl = typeof input.dataUrl === 'string' ? input.dataUrl : ''
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
    if (!m) throw new Error('dataUrl must be a base64 PNG')
    const dir = join(PERSONAS_DIR, id)
    await writeFile(join(dir, 'avatar.png'), Buffer.from(m[1], 'base64'))
    await persona.writePersona({ ...existing, id, avatar: 'avatar.png' })
    log.info({ id }, 'persona avatar saved')
    const saved = await persona.getPersona(id)
    return { ok: true, id, persona: saved ? { ...saved, ...(await avatarInfo(id)) } : saved }
  },
  async deletePersona(input) {
    const id = str(input.id)
    if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) throw new Error('Invalid id')
    if (!(await persona.getPersona(id))) throw new Error('Persona not found')
    await rm(join(PERSONAS_DIR, id), { recursive: true, force: true })
    log.info({ id }, 'persona removed')
    return { ok: true }
  },
}

// ── Permissions ────────────────────────────────────────────────────

const AddRuleSchema = z.object({
  toolName: z.string().min(1).max(200),
  ruleContent: z.string().max(500).optional(),
  behavior: z.enum(['allow', 'deny', 'ask']),
  layer: z.enum(['session', 'project', 'local', 'user', 'policy']).default('local'),
  /** Optional: index in the layer's array to insert at (default: append) */
  index: z.number().int().optional(),
})

const DeleteRuleSchema = z.object({
  layer: z.enum(['session', 'project', 'local', 'user', 'policy']),
  toolName: z.string().min(1).max(200),
  ruleContent: z.string().max(500).optional(),
  behavior: z.enum(['allow', 'deny', 'ask']),
})

const MatchSchema = z.object({
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
})

const PresetBody = z.object({
  /** A dsh-advertised preset id (checked against the live registry below — the
   *  same choices dsh's own settings schema offers). */
  preset: z.string().min(1).max(64),
})

/** The engine's permission seam (published by @lucky/dsh-permissions over
 *  dsh's own preset service), or null while the host is down. */
async function permissionRegistry(): Promise<AgentPermissionsService | null> {
  if (!isAgentRuntimeReady()) return null
  try {
    return (await getAgentContext()).permissions ?? null
  } catch {
    return null
  }
}

/** The session the Live2D window drives — the active session. The pet sends no
 *  explicit id, so its turns resolve the same value. */
function live2dSession(): string {
  return getActiveSessionId() ?? 'main'
}

/** One-shot per engine generation: relay the permission seam's change
 *  notifications onto the lucky bus, so a preset flip from ANY writer (this
 *  endpoint or the dsh composer's /permissions — same host process) reaches
 *  the open panel by subscription instead of it polling. Keyed by the runtime
 *  generation alone — `ctx.permissions` hands out a fresh traceable proxy per
 *  access, so a service-identity check would re-subscribe on every snapshot —
 *  and a listener left behind by a retired tree never dispatches. */
let modeWatch: { generation: number; dispose: () => void } | null = null
async function attachModeWatch(): Promise<void> {
  if (!isAgentRuntimeReady()) return
  const generation = getAgentRuntimeInfo().generation
  if (modeWatch?.generation === generation) return
  try {
    const permissions = (await getAgentContext()).permissions
    if (!permissions?.onChange) return
    // A concurrent read may have attached while this one awaited.
    if (modeWatch?.generation === generation) return
    modeWatch?.dispose()
    modeWatch = {
      generation,
      dispose: permissions.onChange(() => {
        if (getAgentRuntimeInfo().generation !== generation) return
        dispatch(EVENTS.PERMISSION_MODE_CHANGED)
      }),
    }
  } catch (e) {
    modeWatch = null
    log.debug({ err: errorMessage(e) }, 'permission mode watch not attached yet')
  }
}

/** One advertised dsh preset, projected through the registry's own option and
 *  spec builders. Exported — the console's permission panel reads this shape. */
export interface DshPresetSpec {
  id: string
  name?: string
  description?: string
  sandbox: string
  approval: string
}

/** The live mode snapshot: the preset in force for the session the Live2D
 *  window drives, plus the advertised preset table (whatever the deployed dsh
 *  registry carries — never a lucky-side copy of the ids). */
export interface PermissionModeState {
  dshAvailable: boolean
  preset: string | null
  /** The session the snapshot describes, so the panel can name it. */
  session: string
  presets: DshPresetSpec[]
}

async function modeSnapshot(): Promise<PermissionModeState> {
  void attachModeWatch()
  const session = live2dSession()
  const permissions = await permissionRegistry()
  if (!permissions) return { dshAvailable: false, preset: null, session, presets: [] }
  // The process catalog is dsh's current selection surface: configured
  // presets in table order, plus Auto while its integration is live.
  return {
    dshAvailable: true,
    preset: await permissions.presetOf(session),
    session,
    presets: permissions.catalog().options,
  }
}

const permissionMethods: Record<string, Handler> = {
  list() {
    const perm = loadPermissions()
    return {
      session: perm.session,
      project: perm.project,
      local: perm.local,
      user: perm.user,
      policy: perm.policy,
    }
  },
  add(input) {
    const parsed = AddRuleSchema.safeParse(input)
    if (!parsed.success) throw new Error('invalid body')

    const { toolName, ruleContent, behavior, layer, index } = parsed.data
    const newRule = { toolName, ...(ruleContent ? { ruleContent } : {}), behavior, createdAt: Date.now() }

    const next = { ...loadPermissions() }
    const rules = (next[layer] = [...next[layer]])
    if (typeof index === 'number' && index >= 0 && index <= rules.length) {
      rules.splice(index, 0, newRule)
    } else {
      rules.push(newRule)
    }

    try {
      writePermissions(next)
      log.info({ toolName, ruleContent, behavior, layer }, 'Permission rule added')
      return { ok: true, rule: newRule, layer, count: rules.length }
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'Failed to save permission rule')
      throw new Error(`failed to save: ${errorMessage(e)}`)
    }
  },
  delete(input) {
    const parsed = DeleteRuleSchema.safeParse(input)
    if (!parsed.success) throw new Error('invalid body')

    const { layer, toolName, ruleContent, behavior } = parsed.data
    const next = { ...loadPermissions() }
    const rules = next[layer]
    const i = rules.findIndex(
      r => r.toolName === toolName && (r.ruleContent ?? '') === (ruleContent ?? '') && r.behavior === behavior,
    )
    if (i < 0) throw new Error('rule not found')
    const removed = rules[i]
    next[layer] = rules.filter((_, j) => j !== i)

    try {
      writePermissions(next)
      log.info({ toolName: removed.toolName, layer }, 'Permission rule deleted')
      return { ok: true, removed, layer, count: next[layer].length }
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'Failed to delete permission rule')
      throw new Error(`failed to save: ${errorMessage(e)}`)
    }
  },
  match(input) {
    const parsed = MatchSchema.safeParse(input)
    if (!parsed.success) throw new Error('invalid body')
    const { toolName, args = {} } = parsed.data
    const m = matchPermissionPattern(toolName, args)
    return m
      ? { match: true, layer: m.layer, behavior: m.behavior, toolName: m.toolName, ruleContent: m.ruleContent }
      : { match: false }
  },
  async getMode() {
    return modeSnapshot()
  },
  async setMode(input) {
    const parsed = PresetBody.safeParse(input)
    if (!parsed.success) throw new Error('invalid body')
    if (!isAgentRuntimeReady()) throw new Error('dsh host not ready')
    const preset = parsed.data.preset
    const permissions = await permissionRegistry()
    // 'custom' is dsh's derived not-a-preset state — never a switch target.
    const choices = permissions
      ? permissions.catalog().options.map(option => option.id).filter(id => id !== 'custom')
      : []
    if (!permissions || !choices.includes(preset)) {
      throw new Error(`unknown preset "${preset}"`)
    }
    const sid = live2dSession()
    let session: AgentSessionHandle | undefined
    try {
      const ctx = await getAgentContext()
      session = ctx.sessions.get(sid)
      if (!session) {
        await getAgentTurns().then(turns => turns.ensure(sid))
        session = ctx.sessions.get(sid)
      }
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'Failed to set permission preset')
      throw new Error(`failed to set preset: ${errorMessage(e)}`)
    }
    if (!session) throw new Error(`session "${sid}" has no live agent to switch`)
    try {
      permissions.set(session, preset)
      log.info({ preset, sid }, 'permission preset switched on the live2d session')
      return await modeSnapshot()
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'Failed to set permission preset')
      throw new Error(`failed to set preset: ${errorMessage(e)}`)
    }
  },
}

// ── Memory ─────────────────────────────────────────────────────────

export interface MemoryTarget {
  entries: string[]
  charCount: number
  charLimit: number
}

/** The graph payload the console's memory panel reads — declared here (the
 *  handler is where the three sources are joined) rather than restated there. */
export interface MemoryGraphBody {
  available: boolean
  sessionId: string
  memory: MemoryTarget
  user: MemoryTarget
  knowledge: KnowledgeGraph
  personas: PersonaCard[]
  distilled: DistilledMemory | null
}

const target = (entries: string[], charLimit: number): MemoryTarget => ({
  entries,
  charCount: entriesChars(entries),
  charLimit,
})

/** The graph's anchor for one character: its persona.json parsed, so the node
 *  preview shows the real persona (character / traits / backstory) rather than
 *  an id+name shell. No anchor when the file is missing or unreadable — the
 *  graph then hangs off the knowledge hub alone. */
async function personaCard(id: string): Promise<PersonaCard[]> {
  try {
    const p = JSON.parse(await readFile(join(PERSONAS_DIR, id, 'persona.json'), 'utf-8')) as {
      name?: unknown
      character?: unknown
      traits?: unknown
      backstory?: unknown
    }
    return [
      {
        id,
        name: typeof p.name === 'string' ? p.name : id,
        ...(typeof p.character === 'string' && p.character ? { character: p.character } : {}),
        ...(Array.isArray(p.traits)
          ? { traits: p.traits.filter((t): t is string => typeof t === 'string' && t !== '') }
          : {}),
        ...(typeof p.backstory === 'string' && p.backstory ? { backstory: p.backstory } : {}),
      },
    ]
  } catch {
    return []
  }
}

const memoryMethods: Record<string, Handler> = {
  async search(input) {
    const sid = (typeof input.session === 'string' && input.session) || getActiveSessionId() || 'main'
    const query = typeof input.q === 'string' ? input.q : ''
    if (query.trim() === '') return { query, total: 0, hits: [] }
    const limitRaw = Number(input.limit ?? '8')
    const limit = Number.isFinite(limitRaw) ? Math.min(20, Math.max(1, Math.trunc(limitRaw))) : 8
    const scopeRaw = typeof input.scope === 'string' ? input.scope : undefined
    const scope = scopeRaw === 'memory' || scopeRaw === 'user' || scopeRaw === 'knowledge' ? scopeRaw : 'all'
    const charId = (await persona.getSessionPersona(sid)).id
    const layers = await buildMemoryLayers(sid, charId)
    return searchMemoryLayers(layers, query, limit, scope)
  },
  async distill(input) {
    const sid = typeof input.sessionId === 'string' && input.sessionId
      ? input.sessionId
      : (getActiveSessionId() ?? 'main')
    const charId = (await persona.getSessionPersona(sid)).id
    const layers = await buildMemoryLayers(sid, charId)
    if (layers.atoms.length === 0) throw new Error('没有可整理的记忆原子')
    const selection = getGlobalDefaultModel()
    const slash = selection.indexOf('/')
    if (slash <= 0) throw new Error('未配置全局默认模型，无法整理记忆')
    const provider = selection.slice(0, slash)
    const model = selection.slice(slash + 1)
    const ctx = await getAgentContext()
    const llm = ctx.llm
    if (llm.stream === undefined) throw new Error('agent LLM stream unavailable')
    try {
      let text = ''
      let truncated = false
      for await (const chunk of llm.stream({
        provider,
        model,
        sessionId: sid,
        messages: [{ role: 'user', content: [{ type: 'text', text: distillPrompt(layers) }] }],
        system: 'You consolidate memory. Return only the requested JSON.',
        temperature: 0,
        maxTokens: 4096,
      })) {
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
        // The adapter reports failures as a terminal finish chunk, not a throw;
        // ignore it and an empty reply reads as "no JSON" no matter the cause.
        if (chunk.type === 'finish' && chunk.reason?.kind === 'error') {
          throw new Error(chunk.reason.failure?.message ?? 'model call failed')
        }
        if (chunk.type === 'finish' && chunk.reason?.kind === 'aborted') {
          throw new Error('model call aborted')
        }
        if (chunk.type === 'finish' && chunk.reason?.kind === 'max-tokens') {
          truncated = true
        }
      }
      if (truncated) throw new Error('整理结果过长，模型输出达到上限；请减少记忆内容后重试')
      const result = parseDistilled(text, selection)
      await writeDistilled(sid, result)
      return result
    } catch (e) {
      // The console labels this failure itself; the server reports the cause.
      throw new Error(errorMessage(e))
    }
  },
  async graph(input) {
    // The agent's notes are per session: the caller names one, else the active
    // session answers, else the documented default thread. Knowledge follows the
    // same session: the character it is bound to is the character whose base is
    // in the session's prompt.
    const sid = (typeof input.session === 'string' && input.session) || getActiveSessionId() || 'main'
    const charId = (await persona.getSessionPersona(sid)).id
    const [user, memory, knowledge, distilled] = await Promise.all([
      readEntries('user', ''),
      readEntries('memory', sid),
      knowledgeGraph(charId),
      readDistilled(sid),
    ])
    const body: MemoryGraphBody = {
      available: true,
      sessionId: sid,
      memory: target(memory, ENTRY_LIMITS.memory),
      user: target(user, ENTRY_LIMITS.user),
      knowledge,
      personas: await personaCard(charId),
      distilled,
    }
    return body
  },
}

// ── Gateway ────────────────────────────────────────────────────────

/** Resolve the gateway service, or null when the host isn't up. */
async function gatewayService(): Promise<AgentGatewayService | null> {
  if (!isAgentRuntimeReady()) return null
  try {
    const ctx = await getAgentContext()
    const svc = ctx.get('gateway') as AgentGatewayService | undefined
    return svc ?? null
  } catch {
    return null
  }
}

const gatewayMethods: Record<string, Handler> = {
  /** Body: GatewayStatusSnapshot — `platforms[]` rows are `{id, platform,
   *  state, error?}` (an instance id plus the adapter type running it),
   *  `connected` lists instance ids, `metrics` is keyed by instance id. */
  async status() {
    const svc = await gatewayService()
    if (!svc) return { available: false, platforms: [], connected: [], metrics: {}, logs: [] }
    return svc.status()
  },
  async logs() {
    const svc = await gatewayService()
    if (!svc) return { available: false, logs: [] }
    return { logs: svc.logs() }
  },
  /** Body: the loaded config in camelCase — `platforms` keyed by instance id,
   *  each entry carrying `platform` (adapter type), `sessionId?`,
   *  `credentialRefs`, and `credentialConfigured` (reference → whether a value
   *  currently resolves, never the value). */
  async getConfig() {
    const svc = await gatewayService()
    if (!svc) throw new Error('gateway unavailable')
    return svc.config()
  },
  /** Body: the same document in the on-disk snake_case dialect (the frontend
   *  converts on the way in). Replaces the config and reconnects every instance. */
  async setConfig(input) {
    const svc = await gatewayService()
    if (!svc) throw new Error('gateway unavailable')
    await svc.updateConfig(input)
    return { ok: true, status: svc.status() }
  },
  /** `id` is the instance id. */
  async reconnect(input) {
    const svc = await gatewayService()
    if (!svc) throw new Error('gateway unavailable')
    const result = await svc.reconnect(str(input.id))
    if (!result.ok) throw new Error(result.error ?? 'reconnect failed')
    return { ok: true }
  },
  /** Body: `{sessionId: string | null}` — the session this instance drives, or
   *  null to clear the binding, so the next conversation creates its own session.
   *  Persisted to the instance's config; nothing reconnects. */
  async setSession(input) {
    const svc = await gatewayService()
    if (!svc) throw new Error('gateway unavailable')
    const sessionId = typeof input.sessionId === 'string' && input.sessionId ? input.sessionId : null
    const result = await svc.setSessionBinding(str(input.id), sessionId)
    if (!result.ok) throw new Error(result.error ?? 'binding failed')
    return { ok: true }
  },
  /** `slot` — the value the instance's secret slot resolves to, read through
   *  the host credential seam, so a console field shows the secret actually
   *  stored. A slot the instance's platform does not take, and an instance the
   *  config lacks, are both null. */
  async getCredential(input) {
    const svc = await gatewayService()
    if (!svc) throw new Error('gateway unavailable')
    try {
      const value = await svc.credentialValue(str(input.id), str(input.slot))
      return { value }
    } catch (e) {
      throw new Error(errorMessage(e))
    }
  },
  /** Body: `{value}` — write the secret the instance's `slot` references. A
   *  slot the instance's platform does not take is refused rather than written
   *  under a name nothing reads. */
  async setCredential(input) {
    const svc = await gatewayService()
    if (!svc) throw new Error('gateway unavailable')
    if (typeof input.value !== 'string' || !input.value) throw new Error('value required')
    const instanceId = str(input.id)
    const slot = str(input.slot)
    const ref = await svc.credentialRef(instanceId, slot)
    if (!ref) throw new Error(`instance "${instanceId}" has no "${slot}" credential slot`)
    try {
      await svc.setCredential(instanceId, slot, input.value)
    } catch (e) {
      throw new Error(errorMessage(e))
    }
    return { ok: true }
  },
  /** Body: `{text, chatId?}` — push one message into the instance's
   *  conversation, with no inbound message to answer. */
  async send(input) {
    const svc = await gatewayService()
    if (!svc) throw new Error('gateway unavailable')
    const text = typeof input.text === 'string' ? input.text : ''
    if (!text.trim()) throw new Error('text required')
    const chatId = typeof input.chatId === 'string' && input.chatId ? input.chatId : undefined
    const result = await svc.send(str(input.id), text, chatId)
    if (!result.success) throw new Error(result.error ?? 'send failed')
    return { ok: true, ...(result.messageId ? { messageId: result.messageId } : {}) }
  },
  /** Body: `{platform}` — names the instance. Clears the instance's session
   *  binding, so the next inbound message creates a session through dsh's own
   *  seam; nothing is archived. */
  async resetSession(input) {
    const svc = await gatewayService()
    if (!svc) throw new Error('gateway unavailable')
    const platform = typeof input.platform === 'string' ? input.platform : ''
    if (!platform) throw new Error('platform required')
    const result = await svc.resetSession(platform)
    if (!result.ok) throw new Error(result.error ?? 'reset failed')
    return { ok: true }
  },
}

export const handlers: Record<string, Handler> = {
  ...Object.fromEntries(Object.entries(personaMethods).map(([k, v]) => [`personas.${k}`, v])),
  ...Object.fromEntries(Object.entries(permissionMethods).map(([k, v]) => [`permissions.${k}`, v])),
  ...Object.fromEntries(Object.entries(memoryMethods).map(([k, v]) => [`memory.${k}`, v])),
  ...Object.fromEntries(Object.entries(gatewayMethods).map(([k, v]) => [`gateway.${k}`, v])),
}
