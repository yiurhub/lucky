// Gateway API — visualization + management data from the @lucky/dsh-gateway
// plugin, read through the backend's /api/v1/gateway routes. Status/logs are
// plugin-memory only (boot-scoped, reset on backend restart); config is the
// on-disk ~/.lucky/gateway.json. GET returns camelCase (the plugin's
// PlatformConfig), but the config loader reads snake_case keys — so PUT
// payloads are converted to the on-disk dialect here.
//
// Everything here is keyed by gateway *instance id* — the gateway.json key —
// never by adapter type, so several instances of one platform are each
// addressable.

import { getApiBaseUrl } from './base'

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

/** Status snapshot. The backend answers 503 + an empty available:false body
 *  while the dsh host boots — surfaced as data, not an error, so the page
 *  keeps rendering its offline state. */
export async function gatewayStatus(): Promise<GatewayStatusSnapshot> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/gateway/status`)
  if (res.status === 503) return EMPTY_STATUS
  if (!res.ok) throw new Error(`gateway/status ${res.status}`)
  return (await res.json()) as GatewayStatusSnapshot
}

/** Recent gateway log ring (last 200 entries). */
export async function gatewayLogs(): Promise<GatewayLogEntry[]> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/gateway/logs`)
  if (res.status === 503) return []
  if (!res.ok) throw new Error(`gateway/logs ${res.status}`)
  const body = (await res.json()) as { logs?: GatewayLogEntry[] }
  return body.logs ?? []
}

export async function gatewayConfig(): Promise<GatewayConfig> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/gateway/config`)
  if (!res.ok) throw new Error(`gateway/config ${res.status}`)
  return (await res.json()) as GatewayConfig
}

/** One instance entry in the on-disk dialect. Every field the loader reads is
 *  emitted, so a round-trip never drops an instance's platform type. */
const snakePlatform = (p: PlatformConfig): Record<string, unknown> => ({
  platform: p.platform,
  enabled: p.enabled,
  session_id: p.sessionId,
  credential_refs: p.credentialRefs,
  home_channel: p.homeChannel,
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
  const base = await getApiBaseUrl()
  const body = {
    platforms: Object.fromEntries(Object.entries(cfg.platforms).map(([k, v]) => [k, snakePlatform(v)])),
    session_reset: cfg.sessionReset,
  }
  const res = await fetch(`${base}/api/v1/gateway/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`gateway/config PUT ${res.status}`)
  return (await res.json()) as { ok: boolean; status: GatewayStatusSnapshot }
}

/** Reconnect one instance (load config → connect just that entry). */
export async function reconnectGatewayInstance(instanceId: string): Promise<{ ok: boolean; error?: string }> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/gateway/platforms/${encodeURIComponent(instanceId)}/reconnect`, {
    method: 'POST',
  })
  return (await res.json()) as { ok: boolean; error?: string }
}

/** Point an instance at the session it drives, or clear the binding (null) so
 *  the next conversation derives its own. Persisted on the instance — nothing
 *  reconnects. */
export async function setGatewaySession(
  instanceId: string,
  sessionId: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/gateway/platforms/${encodeURIComponent(instanceId)}/session`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  })
  return (await res.json()) as { ok: boolean; error?: string }
}

/** Write the secret an instance's `slot` references into the host credential
 *  store. */
export async function setGatewayCredential(
  instanceId: string,
  slot: string,
  value: string,
): Promise<{ ok: boolean; error?: string }> {
  const base = await getApiBaseUrl()
  const res = await fetch(
    `${base}/api/v1/gateway/platforms/${encodeURIComponent(instanceId)}/credentials/${encodeURIComponent(slot)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value }),
    },
  )
  return (await res.json()) as { ok: boolean; error?: string }
}

/** The value an instance's `slot` currently resolves to, read from the host
 *  credential store through the plugin — what makes a saved secret visible
 *  again on a reopened form. Null while nothing is stored there. */
export async function gatewayCredential(instanceId: string, slot: string): Promise<string | null> {
  const base = await getApiBaseUrl()
  const res = await fetch(
    `${base}/api/v1/gateway/platforms/${encodeURIComponent(instanceId)}/credentials/${encodeURIComponent(slot)}`,
  )
  if (!res.ok) return null
  const body = (await res.json()) as { value?: string | null }
  return body.value ?? null
}

/** Clear the instance's session binding, so its next inbound message creates a
 *  session and binds that. Nothing is archived: dsh's log is append-only, so
 *  the conversation started over from stays listed. */
export async function resetGatewaySession(instanceId: string): Promise<{ ok: boolean; error?: string }> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/gateway/sessions/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: instanceId }),
  })
  return (await res.json()) as { ok: boolean; error?: string }
}


export interface GatewaySearchHit {
  layer: 'L1' | 'L2' | 'L3'
  kind: 'log' | 'instance' | 'service'
  id: string
  text: string
  source: string
  score: number
}

/** Search L1 logs, L2 instances and L3 service state. */
export async function searchGateway(query: string, limit = 10): Promise<{ query: string; total: number; hits: GatewaySearchHit[] }> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/gateway/search?q=${encodeURIComponent(query)}&limit=${limit}`)
  if (res.status === 503) return { query, total: 0, hits: [] }
  if (!res.ok) throw new Error(`gateway/search ${res.status}`)
  return (await res.json()) as { query: string; total: number; hits: GatewaySearchHit[] }
}
