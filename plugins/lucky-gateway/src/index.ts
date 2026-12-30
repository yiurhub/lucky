/**
 * dsh adapter for the engine-neutral messaging gateway (`@lucky/gateway`).
 *
 * The engine — platform adapters, inbound dispatch, delivery, session reset,
 * voice modes and the credential/activity reads it needs — lives in that
 * package. This plugin binds it to dsh: turns ride the backend's
 * `agentBridge` (the same seam the chat route uses), the idle-reset clock
 * reads `ctx.sessionQuery`, credentials go through `ctx.credentials`, and
 * `parks.ts` installs the approval / user-question relay on dsh's own
 * waterfalls. It publishes the engine as the `gateway` ctx service the backend
 * API routes read, and boots the engine when `~/.lucky/gateway.json` exists.
 *
 * One broken platform never blocks the others: each connect runs in its own
 * try/catch and lands in the engine's status map, so the gateway stays
 * partially up.
 */

import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import z from '@deepseek-ai/schemastery'
import { bus, EVENTS } from '@lucky/events'
import type { AgentContext, AgentGatewayService, AgentGatewayVoiceMode } from '@lucky/agent-contract'
import type {} from '@lucky/tts'
import type {} from '@lucky/stt'
import {
  createGateway,
  gatewayConfigExists,
  gatewayLogger,
  initGateway,
  shutdownGateway,
  type GatewayEngine,
  type GatewayHostPort,
} from '@lucky/gateway'
import { setStoredCredential } from '@lucky/dsh-core/credentials.js'
import { provideGatewayBridge } from '@lucky/dsh-core/gateway-bridge.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { installParkRelay } from './parks.js'

const log = gatewayLogger('gateway')

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-gateway'

/** The dsh services the gateway bridge reads off this tree. `agentBridge`'s
 *  session creation calls the controller and the workspace registry, and the
 *  mention rewrite reads the live agent — property access needs the inject. */
export const inject = ['agents', 'sessionController', 'workspaceRegistry'] as const

/** Plugin configuration schema (no options — ~/.lucky/gateway.json drives it). */
export const Config = z.object({})
export interface ResolvedConfig extends Record<string, unknown> {}

/** The turn seam the lucky backend provides on the host tree. Resolved per
 *  message: this plugin applies before the backend registers the bridge. */
interface LuckyAgentBridge {
  createSession(): Promise<string>
  turn(
    sessionId: string,
    text: string,
    opts?: {
      onDelta?: (delta: string) => void
      images?: Array<{ data: Uint8Array; mediaType: string; name?: string }>
      files?: Array<{ data: Uint8Array; name?: string }>
    },
  ): Promise<{ sessionId: string; reply: string }>
}

/** The dsh session log reader the idle-reset clock asks — the final event
 *  time of a bound session's log. */
interface SessionQueryFace {
  readSession(sessionId: SessionId): Promise<{
    session: { createdAt: number }
    events: Array<{ time: number }>
  }>
}

/** dsh's credential service, read through the host tree. */
interface CredentialSeam {
  resolve(ref: string): Promise<{ value?: string } | undefined>
  describe(ref: string): Promise<{ configured: boolean }>
}

/** The `gateway` ctx service — the engine's face on the dsh tree. */
class GatewayService extends Service implements AgentGatewayService {
  constructor(ctx: Context, private readonly engine: GatewayEngine) {
    super(ctx, 'gateway')
  }

  status() {
    return this.engine.status()
  }

  logs() {
    return this.engine.logs()
  }

  config() {
    return this.engine.config()
  }

  updateConfig(cfg: unknown) {
    return this.engine.updateConfig(cfg)
  }

  reconnect(instanceId: string) {
    return this.engine.reconnect(instanceId)
  }

  setSessionBinding(instanceId: string, sessionId: string | null) {
    return this.engine.setSessionBinding(instanceId, sessionId)
  }

  credentialRef(instanceId: string, slot: string) {
    return this.engine.credentialRef(instanceId, slot)
  }

  credentialValue(instanceId: string, slot: string) {
    return this.engine.credentialValue(instanceId, slot)
  }

  setCredential(instanceId: string, slot: string, value: string) {
    return this.engine.setCredential(instanceId, slot, value)
  }

  send(instanceId: string, content: string, chatId?: string) {
    return this.engine.send(instanceId, content, chatId)
  }

  resetSession(instanceId: string) {
    return this.engine.resetSession(instanceId)
  }

  handleWebhook(request: Request) {
    return this.engine.handleWebhook(request)
  }

  handleFeishu(request: Request, instanceId?: string) {
    return this.engine.handleFeishu(request, instanceId)
  }

  turnTargetOf(sessionId: string) {
    return this.engine.turnTargetOf(sessionId)
  }

  voiceTargetOf(sessionId: string) {
    return this.engine.voiceTargetOf(sessionId)
  }

  voiceModeOf(instanceId: string, chatId: string) {
    return this.engine.voiceModeOf(instanceId, chatId)
  }

  setVoiceMode(instanceId: string, chatId: string, mode: AgentGatewayVoiceMode) {
    return this.engine.setVoiceMode(instanceId, chatId, mode)
  }

  voiceChannelJoin(instanceId: string, chatId: string, userId?: string, guildId?: string) {
    return this.engine.voiceChannelJoin(instanceId, chatId, userId, guildId)
  }

  voiceChannelLeave(instanceId: string, chatId: string, guildId?: string) {
    return this.engine.voiceChannelLeave(instanceId, chatId, guildId)
  }

  voiceChannelInfo(instanceId: string, guildId?: string) {
    return this.engine.voiceChannelInfo(instanceId, guildId)
  }
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Creates the
 * engine with dsh's ports and publishes the `gateway` service; once the
 * credential provider is composed and a gateway.json exists, boots the engine
 * (instances connect in the background; a broken one never blocks boot).
 * Disposal stops every adapter.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    // The dsh side of the bridge lives with the engine adapter, not the
    // engine-neutral boot hook; publish it before the gateway can dispatch.
    provideGatewayBridge(ctx)
    const bridge = (): LuckyAgentBridge => {
      const found = ctx.get('agentBridge') as LuckyAgentBridge | undefined
      if (!found) throw new Error('agent bridge unavailable — lucky backend not ready')
      return found
    }
    const host: GatewayHostPort = {
      createSession: () => bridge().createSession(),
      turn: (sessionId, text, opts) => bridge().turn(sessionId, text, opts),
      synthesizeVoice: async (text, sessionId) => {
        const tts = ctx.get('tts')
        return tts === undefined ? undefined : tts.synthesizeVoice(text, sessionId)
      },
      transcribePcm: async (pcm) => {
        const stt = ctx.get('stt')
        if (stt === undefined) throw new Error('STT service unavailable')
        return stt.transcribePcm(pcm)
      },
      lastActivity: async (sessionId) => {
        const query = ctx.get('sessionQuery') as SessionQueryFace | undefined
        if (!query) {
          log.warn({ session: sessionId }, 'no session query engine — idle reset cannot be armed')
          return null
        }
        try {
          const snapshot = await query.readSession(SessionId(sessionId))
          return snapshot.events.at(-1)?.time ?? snapshot.session.createdAt
        } catch (e) {
          log.warn({ session: sessionId, err: errorMessage(e) }, 'session log unreadable — idle reset not armed')
          return null
        }
      },
      resolveCredential: async (ref) => {
        const seam = ctx.get('credentials') as CredentialSeam | undefined
        if (!seam) throw new Error('credential store unavailable')
        return (await seam.resolve(ref))?.value ?? null
      },
      describeCredential: async (ref) => {
        const seam = ctx.get('credentials') as CredentialSeam | undefined
        if (!seam) return { configured: false }
        return { configured: (await seam.describe(ref)).configured }
      },
      setCredential: async (ref, value) => {
        // setStoredCredential reads only the credentials service off the tree.
        await setStoredCredential(ctx as unknown as AgentContext, ref, value)
      },
    }
    // The console is event-driven: one coalesced bus event per burst of engine
    // activity (a log line or a config write — an unbound chat's first message
    // creates and binds its session through both). No panel polling.
    let disposed = false
    const isDisposed = (): boolean => disposed
    let scheduled = false
    let announceTimer: ReturnType<typeof setTimeout> | undefined
    const announce = (): void => {
      if (scheduled) return
      scheduled = true
      announceTimer = setTimeout(() => {
        scheduled = false
        announceTimer = undefined
        bus.emit(EVENTS.GATEWAY_CHANGED)
      }, 50)
    }
    new GatewayService(ctx, createGateway(host, announce))
    // Park relay: dsh's approval and user-question waterfalls reach the chat
    // the bound session talks to (parks.ts) — a chat platform has no card.
    installParkRelay(ctx)
    // An instance resolves its declared credential references at connect, and
    // this row applies concurrently with the provider that composes the seam —
    // a strict read here would see a still-initializing service as absent.
    // `inject` is the seam that waits.
    ctx.inject(['credentials'], () => {
      void (async () => {
        try {
          if (isDisposed() || !(await gatewayConfigExists())) return
          if (isDisposed()) return
          await initGateway()
        } catch (e) {
          log.error({ err: errorMessage(e) }, 'initGateway failed — instances offline')
        }
      })()
    })
    return async () => {
      disposed = true
      scheduled = false
      if (announceTimer !== undefined) clearTimeout(announceTimer)
      announceTimer = undefined
      await shutdownGateway()
    }
  }, 'lucky-gateway.apply()')
}
