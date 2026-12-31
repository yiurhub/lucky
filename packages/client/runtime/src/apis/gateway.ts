// Gateway API — visualization + management data from the @lucky/dsh-gateway
// plugin over the provider RPC surface. Status/logs are plugin-memory only
// (boot-scoped, reset on backend restart); config is the on-disk
// ~/.lucky/gateway.json. `gateway.getConfig` returns camelCase (the plugin's
// PlatformConfig), but the config loader reads snake_case keys — so writes
// are converted to the on-disk dialect here.
//
// Everything here is keyed by gateway *instance id* — the gateway.json key —
// never by adapter type, so several instances of one platform are each
// addressable.

import { invoke, invokeOrNull } from '@lucky/client-runtime/remote/index.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'

/** Live state of one instance: the id that addresses it plus the adapter type
 *  running it. */
export interface GatewayPlatformStatus {
  id: string
  platform: string
  state: 'connected' | 'error' | 'disabled'
  error?: string
}

export interface GatewayPlatformMetrics {
  inbound: number
  outbound: number
  failed: number
}

export interface GatewayLogEntry {
  ts: number
  scope: string
  level: 'info' | 'warn' | 'error' | 'debug'
  text: string
}

export interface GatewayStatusSnapshot {
  available: boolean
  platforms: GatewayPlatformStatus[]
  connected: string[]
  metrics: Record<string, GatewayPlatformMetrics>
  logs: GatewayLogEntry[]
}

export interface SessionResetPolicy {
  mode: 'daily' | 'idle' | 'both' | 'none'
  atHour: number
  idleMinutes: number
  notify: boolean
  notifyExcludePlatforms: string[]
}

export interface PlatformConfig {
  /** Adapter type this instance runs. */
  platform: string
  enabled: boolean
  /** Session this instance drives — every chat of the instance talks in it.
   *  Unset → the next inbound message creates one through dsh's session seam
   *  and binds it. */
  sessionId?: string
  /** Secret slot → credential reference, resolved from the dsh credential
   *  store at connect. Secret values never live in the config. */
  credentialRefs: Record<string, string>
  /** Credential reference → whether a value currently resolves for it. Answered
   *  by the config GET only: nothing sends it back, and the value itself never
   *  crosses. */
  credentialConfigured?: Record<string, boolean>
  homeChannel?: { platform?: string; chatId?: string; name?: string; threadId?: string; userId?: string }
  /** The chat this instance last spoke in — persisted by the engine; the
   *  console's save must round-trip it or a restart forgets where to notify. */
  lastChatId?: string
  replyToMode: 'off' | 'first' | 'all'
  /** Adapter typing indicator (platforms whose adapter implements it). */
  typingIndicator: boolean
  /** Announce a cold (re)connect in the chat the instance talks to. */
  gatewayRestartNotification: boolean
  /** Minutes a relayed approval/ask waits for a chat reply before it settles as
   *  a refusal instead of holding the turn open. Unset → the transport default. */
  parkTimeoutMinutes?: number
  /** Answer a voice message with a synthesized voice message. */
  autoTts: boolean
  /** Transcribe an arriving voice message so the agent reads it. */
  sttEnabled: boolean
  /** Echo the raw transcript back into the chat. */
  sttEchoTranscripts: boolean
  /** Per-chat modes the `/voice` command set; a chat absent here follows
   *  `autoTts`. Written by the command, not by this console — carried so a
   *  save round-trips them instead of erasing every chat's mode. */
  voiceModes?: Record<string, 'off' | 'voice_only' | 'all'>
  extra: Record<string, unknown>
}

export interface GatewayConfig {
  platforms: Record<string, PlatformConfig>
  sessionReset: SessionResetPolicy
}

const EMPTY_STATUS: GatewayStatusSnapshot = {
  available: false,
  platforms: [],
  connected: [],
  metrics: {},
  logs: [],
}

/** Normalize a failed RPC action into the `{ok, error}` result callers expect. */
function failed(e: unknown): { ok: false; error: string } {
  return { ok: false, error: localizedError(e) }
}

/** Status snapshot. The backend answers an empty available:false body while
 *  the dsh host boots — surfaced as data, not an error, so the page keeps
 *  rendering its offline state. */
export async function gatewayStatus(): Promise<GatewayStatusSnapshot> {
  return (await invokeOrNull<GatewayStatusSnapshot>('gateway.status')) ?? EMPTY_STATUS
}

/** Recent gateway log ring (last 200 entries). */
export async function gatewayLogs(): Promise<GatewayLogEntry[]> {
  const body = await invoke<{ logs?: GatewayLogEntry[] }>('gateway.logs')
  return body.logs ?? []
}

export async function gatewayConfig(): Promise<GatewayConfig> {
  return invoke<GatewayConfig>('gateway.getConfig')
}

/** One instance entry in the on-disk dialect. Every field the loader reads is
 *  emitted, so a round-trip never drops an instance's platform type. */
const snakePlatform = (p: PlatformConfig): Record<string, unknown> => ({
  platform: p.platform,
  enabled: p.enabled,
  session_id: p.sessionId,
  credential_refs: p.credentialRefs,
  home_channel: p.homeChannel,
  last_chat_id: p.lastChatId,
  reply_to_mode: p.replyToMode,
  typing_indicator: p.typingIndicator,
  gateway_restart_notification: p.gatewayRestartNotification,
  park_timeout_minutes: p.parkTimeoutMinutes,
  auto_tts: p.autoTts,
  stt_enabled: p.sttEnabled,
  stt_echo_transcripts: p.sttEchoTranscripts,
  voice_modes: p.voiceModes,
  extra: p.extra,
})

/** Persist the config (the plugin converts to the on-disk snake_case dialect) and
 *  reconnect every instance; the response carries the fresh status snapshot. */
export async function saveGatewayConfig(cfg: GatewayConfig): Promise<{ ok: boolean; status: GatewayStatusSnapshot }> {
  const body = {
    platforms: Object.fromEntries(Object.entries(cfg.platforms).map(([k, v]) => [k, snakePlatform(v)])),
    session_reset: cfg.sessionReset,
  }
  return invoke<{ ok: boolean; status: GatewayStatusSnapshot }>('gateway.setConfig', body)
}

/** Reconnect one instance (load config → connect just that entry). */
export async function reconnectGatewayInstance(instanceId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await invoke('gateway.reconnect', { id: instanceId })
    return { ok: true }
  } catch (e) {
    return failed(e)
  }
}

/** Point an instance at the session it drives, or clear the binding (null) so
 *  the next conversation derives its own. Persisted on the instance — nothing
 *  reconnects. */
export async function setGatewaySession(
  instanceId: string,
  sessionId: string | null,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await invoke('gateway.setSession', { id: instanceId, sessionId })
    return { ok: true }
  } catch (e) {
    return failed(e)
  }
}

/** Write the secret an instance's `slot` references into the host credential
 *  store. */
export async function setGatewayCredential(
  instanceId: string,
  slot: string,
  value: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await invoke('gateway.setCredential', { id: instanceId, slot, value })
    return { ok: true }
  } catch (e) {
    return failed(e)
  }
}

/** The value an instance's `slot` currently resolves to, read from the host
 *  credential store through the plugin — what makes a saved secret visible
 *  again on a reopened form. Null while nothing is stored there. */
export async function gatewayCredential(instanceId: string, slot: string): Promise<string | null> {
  const body = await invokeOrNull<{ value?: string | null }>('gateway.getCredential', { id: instanceId, slot })
  return body?.value ?? null
}

/** Push one message into an instance's conversation; `chatId` defaults to the
 *  chat the instance last talked to, then its configured home channel. */
export async function sendGatewayMessage(
  instanceId: string,
  text: string,
  chatId?: string,
): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  try {
    const r = await invoke<{ messageId?: string }>('gateway.send', { id: instanceId, text, chatId })
    return { ok: true, ...(r.messageId ? { messageId: r.messageId } : {}) }
  } catch (e) {
    return failed(e)
  }
}

/** Clear the instance's session binding, so its next inbound message creates a
 *  session and binds that. Nothing is archived: dsh's log is append-only, so
 *  the conversation started over from stays listed. */
export async function resetGatewaySession(instanceId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await invoke('gateway.resetSession', { platform: instanceId })
    return { ok: true }
  } catch (e) {
    return failed(e)
  }
}
