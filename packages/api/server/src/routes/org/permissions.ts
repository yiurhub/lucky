import { errorMessage } from '@lucky/util-core/errors.js'
/** Permission rules API — CRUD for CC-parity rules across layers, backed by
 *  the ~/.lucky/permissions.json store (NOT config.json). Sync store singleton,
 *  so reads are in-memory; writes go through atomic writePermissions(). */

import { Hono } from 'hono'
import { z } from 'zod'
import type { AgentPermissionsService } from '@lucky/agent-contract'
import { loadPermissions, writePermissions, matchPermissionPattern } from '@lucky/permissions'
import { getAgentContext, getAgentRuntimeInfo, getAgentTurns, isAgentRuntimeReady } from '@lucky/agent-runtime'
import { getActiveSessionId } from '@lucky/session/active.js'
import { dispatch, EVENTS } from '@lucky/events'
import logger from '@lucky/util-core/logger.js'

const log = logger('permissions-route')

const app = new Hono()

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

// GET /api/v1/permissions — list all rules by layer
app.get('/', (c) => {
  const perm = loadPermissions()
  return c.json({
    session: perm.session,
    project: perm.project,
    local: perm.local,
    user: perm.user,
    policy: perm.policy,
  })
})

// POST /api/v1/permissions — add a rule to a layer
app.post('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as unknown
  const parsed = AddRuleSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400)
  }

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
    return c.json({ ok: true, rule: newRule, layer, count: rules.length }, 201)
  } catch (e) {
    log.error({ err: errorMessage(e) }, 'Failed to save permission rule')
    return c.json({ error: 'failed to save', message: errorMessage(e) }, 500)
  }
})

// DELETE /api/v1/permissions — remove a rule from a layer by
// (toolName, ruleContent, behavior) match. Index-based removal drifted
// after every add/remove and could delete the wrong rule; value-based
// match is stable across list mutations.
app.delete('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as unknown
  const parsed = DeleteRuleSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400)
  }

  const { layer, toolName, ruleContent, behavior } = parsed.data
  const next = { ...loadPermissions() }
  const rules = next[layer]
  const i = rules.findIndex(
    r => r.toolName === toolName && (r.ruleContent ?? '') === (ruleContent ?? '') && r.behavior === behavior,
  )
  if (i < 0) {
    return c.json({ error: 'rule not found', layer, toolName, ruleContent, count: rules.length }, 404)
  }
  const removed = rules[i]
  next[layer] = rules.filter((_, j) => j !== i)

  try {
    writePermissions(next)
    log.info({ toolName: removed.toolName, layer }, 'Permission rule deleted')
    return c.json({ ok: true, removed, layer, count: next[layer].length })
  } catch (e) {
    log.error({ err: errorMessage(e) }, 'Failed to delete permission rule')
    return c.json({ error: 'failed to save', message: errorMessage(e) }, 500)
  }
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
 *  explicit id, so its turns resolve the same value (renderer `streamChat`'s
 *  `getSessionId()` reads the setting this getter answers). */
function live2dSession(): string {
  return getActiveSessionId() ?? 'main'
}

/** One-shot per engine generation: relay the permission seam's change
 *  notifications onto the lucky bus, so a preset flip from ANY writer (this
 *  route or the dsh composer's /permissions — same host process) reaches the
 *  open panel by subscription instead of it polling. Keyed by the runtime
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
 *  registry carries — never a lucky-side copy of the ids). Options pass
 *  through the registry's own client-option builder so labels follow dsh
 *  verbatim. */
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

// GET /api/v1/permissions/mode — the dsh permission state of the Live2D
// session: its preset id plus the advertised preset table.
app.get('/mode', async c => c.json(await modeSnapshot()))

const PresetBody = z.object({
  /** A dsh-advertised preset id (checked against the live registry below — the
   *  same choices dsh's own settings schema offers). */
  preset: z.string().min(1).max(64),
})

// PUT /api/v1/permissions/mode — switch the Live2D session's preset through
// dsh's own service (the call dsh's composer `/permission <preset>` makes):
// the selection lands in the session log and the sandbox/approval knobs move
// with it, so the running session is gated by it immediately. Nothing global
// is written — other sessions and the new-session default are dsh's own.
app.put('/mode', async (c) => {
  const parsed = PresetBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400)
  if (!isAgentRuntimeReady()) return c.json({ error: 'dsh host not ready' }, 503)
  const preset = parsed.data.preset
  const permissions = await permissionRegistry()
  // 'custom' is dsh's derived not-a-preset state — never a switch target.
  const choices = permissions
    ? permissions.catalog().options.map(option => option.id).filter(id => id !== 'custom')
    : []
  if (!permissions || !choices.includes(preset)) {
    return c.json({ error: `unknown preset "${preset}"`, choices }, 400)
  }
  try {
    const sid = live2dSession()
    const ctx = await getAgentContext()
    let session = ctx.sessions.get(sid)
    if (!session) {
      await getAgentTurns().then(turns => turns.ensure(sid))
      session = ctx.sessions.get(sid)
    }
    if (!session) return c.json({ error: `session "${sid}" has no live agent to switch` }, 503)
    permissions.set(session, preset)
    log.info({ preset, sid }, 'permission preset switched on the live2d session')
    return c.json(await modeSnapshot())
  } catch (e) {
    log.error({ err: errorMessage(e) }, 'Failed to set permission preset')
    return c.json({ error: 'failed to set preset', message: errorMessage(e) }, 500)
  }
})

// POST /api/v1/permissions/match — test a tool call against current rules
const MatchSchema = z.object({
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
})

app.post('/match', async (c) => {
  const body = (await c.req.json().catch(() => null)) as unknown
  const parsed = MatchSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: 'invalid body', details: parsed.error.flatten() }, 400)
  }
  const { toolName, args = {} } = parsed.data
  const m = matchPermissionPattern(toolName, args)
  return c.json(
    m
      ? { match: true, layer: m.layer, behavior: m.behavior, toolName: m.toolName, ruleContent: m.ruleContent }
      : { match: false },
  )
})

export default app
