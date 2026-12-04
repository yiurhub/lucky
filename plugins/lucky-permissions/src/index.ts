/**
 * Lucky-permissions plugin — the lucky rule engine (the allow/deny layers of
 * ~/.lucky/permissions.json) composed as an extra answerer at the FRONT of the
 * dsh approval waterfall. A rule claims the request in either direction: a deny
 * rule rejects before any interactive answerer, an allow rule grants without
 * one — the rule an explicit 「允许始终」 verdict persisted, so the grant
 * authority stays with that human instruction and every unruled call falls
 * through via next() to the dsh-native answerers (web approval card / escalation
 * prompt / OS provider). Permission modes are dsh's native presets — this plugin
 * carries no preset vocabulary of its own.
 *
 * The same rule reaches dsh's own approval card through this package's browser
 * half (client.js, loaded by dsh's `dsh.client` entry): dsh ships no action slot
 * on that card — its decision vocabulary is closed and its two buttons are
 * literal markup — so the half inserts one button into the rendered action row,
 * carrying dsh's own button classes, and posts the request facts to this half's
 * route, which persists exactly what the lucky approval window and the gateway
 * write for the same verdict.
 *
 * The package also publishes the engine-neutral preset seam (`ctx.permissions`,
 * `AgentPermissionsService`): dsh's `permissionPresets` service owns the preset
 * vocabulary, the per-session knob writes and the catalog, and this service
 * only maps them onto the contract — lucky keeps no preset table of its own.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import type {
  AgentPermissionPresetInfo,
  AgentPermissionPresetsService,
  AgentPermissionsService,
} from '@lucky/agent-contract'
import { matchPermissionPattern, rememberApproval } from '@lucky/permissions'
import { loadDshRawLog } from '@lucky/dsh-core/read.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-permissions'

/** Route the browser half posts an approved request to; both halves carry this
 *  path. */
const ROUTE = '/lucky/approval-remember'

/** Recover the raw tool arguments for a call from the session log — the
 *  approval request carries only toolName/callId, but content rules (e.g. a
 *  bash command prefix) need the arguments to match. */
function argsFor(
  agent: { session: { snapshotEvents: () => readonly unknown[] } },
  callId: string,
): Record<string, unknown> {
  try {
    const events = agent.session.snapshotEvents() as Array<{
      type: string
      data?: { callId?: string; arguments?: string }
    }>
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.type === 'tool/call' && e.data?.callId === callId) {
        return JSON.parse(e.data.arguments ?? '{}') as Record<string, unknown>
      }
    }
  } catch {
    /* unparsable args — tool-level rules still gate */
  }
  return {}
}

/** Structural face of dsh's agent registry, addressed by the session id both
 *  halves know. Kept local so the plugin needs no package edge into
 *  @deepseek-ai/dsh-agent. */
interface AgentsFace {
  get(id: string): { session: { snapshotEvents: () => readonly unknown[] } } | undefined
}

/** The arguments the approved call ran with, resolved from the session log a
 *  session id names. A session dsh no longer holds reads as none, and the rule
 *  then matches on the tool alone. */
function argsOfSession(ctx: Context, sessionId: string, callId: string): Record<string, unknown> {
  const agents = ctx.get('agents') as AgentsFace | undefined
  const agent = agents?.get(sessionId)
  return agent && callId ? argsFor(agent, callId) : {}
}

/** Answer one request with a JSON body and own the response lifecycle. */
function reply(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

/** Read one request's JSON body. Malformed input reads as null so a probe can
 *  never take the route down. */
function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        resolve(null)
      }
    })
    req.on('error', () => {
      resolve(null)
    })
  })
}

/** The settings namespace dsh-permission-presets registers. */
const PRESET_NS = 'permission' as SettingsNamespace

/** One selectable preset as dsh's process catalog publishes it. */
interface PresetCatalogEntry { value: string; name?: string; description?: string }

/** dsh's process catalog: the live selectable options plus the configured
 *  table eligible as future-session defaults. */
interface PresetCatalog { options: readonly PresetCatalogEntry[]; defaultOptions: readonly PresetCatalogEntry[] }

/** `ctx.permissionPresets` as this plugin reads it: the contract's preset face
 *  plus the process catalog the contract does not name. */
interface PresetServiceFace extends AgentPermissionPresetsService {
  catalog(): PresetCatalog
}

/**
 * The engine-neutral permission seam over dsh's own preset service. Preset ids,
 * sandbox/approval semantics and the write path stay dsh's; the service only
 * resolves a session's preset (live session first, then its durable log, then
 * the composition default) and forwards the change notifications a panel needs.
 */
class DshPermissions extends Service implements AgentPermissionsService {
  constructor(ctx: Context) {
    super(ctx, 'permissions')
  }

  /** Resolved per call: the tree can be replaced under a long-lived reader. */
  private presets(): PresetServiceFace {
    return this.ctx.get('permissionPresets') as PresetServiceFace
  }

  catalog(): { options: AgentPermissionPresetInfo[] } {
    const presets = this.presets()
    return {
      options: presets.catalog().options.map((option): AgentPermissionPresetInfo => {
        try {
          const spec = presets.resolve(option.value)
          return {
            id: option.value,
            name: option.name,
            description: option.description,
            sandbox: spec.sandbox,
            approval: spec.approval,
          }
        } catch {
          return { id: option.value, name: option.name, description: option.description, sandbox: '', approval: '' }
        }
      }),
    }
  }

  /** The preset in force for a session id: its live twin's own knob derivation
   *  when established, else the selection its durable log carries, else the
   *  composition default dsh pins when it establishes a session. */
  async presetOf(sessionId: string): Promise<string> {
    const sessions = this.ctx.get('sessions') as { get(id: string): unknown } | undefined
    const live = sessions?.get(sessionId)
    if (live) return this.presets().current(live)
    const events = await loadDshRawLog(sessionId) ?? []
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (event.type === 'permission/preset') return event.data.preset
    }
    return this.presets().defaultPreset
  }

  current(session: unknown): string {
    return this.presets().current(session)
  }

  set(session: unknown, name: string): void {
    this.presets().set(session, name)
  }

  get defaultPreset(): string {
    return this.presets().defaultPreset
  }

  /** dsh's permission-settings commits plus its live catalog changes; either
   *  one means the panel's snapshot may have moved. */
  onChange(listener: () => void): () => void {
    const offSettings = this.ctx.on('settings/document-updated', (ns) => {
      if (ns === PRESET_NS) listener()
    })
    const offCatalog = this.ctx.on('permission-presets/catalog-changed', () => {
      listener()
    })
    return () => {
      offSettings()
      offCatalog()
    }
  }
}

/**
 * Plugin apply — registers the rule answerer PREPENDED to the waterfall as a
 * pure rule gate: a matching rule claims the request, every other outcome
 * delegates to the native waterfall. The preset service is published only
 * while dsh's own preset service is composed; the rule gate stays
 * unconditional.
 */
export function apply(ctx: Context): void {
  ctx.on(
    'approval/request',
    async (req, next) => {
      const args = req.callId ? argsFor(req.agent, req.callId) : {}
      const rule = matchPermissionPattern(req.toolName, args)
      if (rule?.behavior === 'deny') return 'rejected'
      // An allow rule is a 「不再询问」 verdict this human already gave — the
      // ask is what it spares, and dsh still executes the granted call.
      if (rule?.behavior === 'allow') return 'allowed-once'
      return next()
    },
    { prepend: true },
  )
  ctx.inject(['permissionPresets'], (scoped: Context) => {
    scoped.effect(() => {
      new DshPermissions(scoped)
      return () => {}
    }, 'lucky-permissions.preset-service')
  })
  // The browser half's rule write, on dsh's own web server — the one seam both
  // halves reach (the same one the session bridge uses).
  ctx.inject(['webServer'], (scoped: Context) => {
    scoped.effect(() =>
      scoped.webServer.register({
        kind: 'exact',
        path: ROUTE,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          // This route writes a PERSISTENT allow rule. dsh's web server fences
          // it: an unset route auth defaults to `required`, and its authorize
          // bail (the authentication-token plugin) rejects a foreign
          // Host/Origin or a caller without the browser session cookie. The
          // retired `connection.requestRejection` gate is gone in dsh 0.2.3.
          if (req.method !== 'POST') {
            reply(res, 405, { error: 'method not allowed' })
            return
          }
          const body = (await readJson(req)) as
            | { toolName?: unknown; callId?: unknown; sessionId?: unknown }
            | null
          const toolName = typeof body?.toolName === 'string' ? body.toolName : ''
          if (!toolName) {
            reply(res, 400, { error: 'toolName required' })
            return
          }
          const callId = typeof body?.callId === 'string' ? body.callId : ''
          const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
          rememberApproval(toolName, sessionId && callId ? argsOfSession(scoped, sessionId, callId) : {})
          reply(res, 200, { ok: true })
        },
      }),
    )
  })
}
