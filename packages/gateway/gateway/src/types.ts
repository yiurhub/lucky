/** Gateway data model — Hermes `gateway/config.py` + `session.py` + `delivery.py`
 *  parity. These are the contracts every platform connector, the delivery
 *  router, and the session store build on. Field names + semantics are
 *  verbatim from the Python dataclasses so the on-disk gateway.json shape is
 *  interchangeable and the system-prompt injection reads identically. */

/** Supported messaging platforms (Hermes `Platform` enum, config.py:272). The
 *  built-in set; plugin platforms extend this at runtime via the registry. */
export type Platform =
  | 'local'
  | 'telegram'
  | 'discord'
  | 'whatsapp'
  | 'whatsapp_cloud'
  | 'slack'
  | 'signal'
  | 'mattermost'
  | 'matrix'
  | 'homeassistant'
  | 'email'
  | 'sms'
  | 'dingtalk'
  | 'api_server'
  | 'webhook'
  | 'msgraph_webhook'
  | 'feishu'
  | 'wecom'
  | 'wecom_callback'
  | 'weixin'
  | 'bluebubbles'
  | 'qqbot'
  | 'yuanbao'
  | 'relay'

/** Default destination for a platform (config.py:421). When a cron job
 *  specifies deliver="telegram" without a chat id, the message goes here. */
export interface HomeChannel {
  platform: string
  chatId: string
  name: string
  threadId?: string
  userId?: string
  scopeId?: string
}

/** How one instance answers (Hermes `_VOICE_MODES`, run_voice.py:36): text
 *  only, voice in → voice out, or every reply spoken. */
export type VoiceMode = 'off' | 'voice_only' | 'all'

/** Controls when sessions reset / lose context (config.py:486). */
export interface SessionResetPolicy {
  mode: 'daily' | 'idle' | 'both' | 'none'
  atHour: number
  idleMinutes: number
  notify: boolean
  notifyExcludePlatforms: string[]
}

export const DEFAULT_RESET_POLICY: SessionResetPolicy = {
  mode: 'none',
  atHour: 4,
  idleMinutes: 1440,
  notify: true,
  notifyExcludePlatforms: ['api_server', 'webhook'],
}

/** One configured gateway instance (config.py:594): the adapter type plus how
 *  that one bot behaves. Instances are plural per type — nothing here is keyed
 *  by platform, only by the instance id that carries it. */
export interface PlatformConfig {
  /** Adapter type this instance runs (a `Platform` value). */
  platform: string
  enabled: boolean
  /** Session this instance drives — every chat of the instance talks in it.
   *  Unset → the next conversation creates one through dsh's session seam and
   *  binds that id here. */
  sessionId?: string
  /** Secret config slot → credential reference, resolved per connect through
   *  the dsh credential seam. A slot names `token` or an `extra` key. */
  credentialRefs: Record<string, string>
  homeChannel?: HomeChannel
  replyToMode: 'off' | 'first' | 'all'
  /** Whether the adapter's own typing indicator is used (`sendTyping`). Only
   *  the platforms whose adapter implements it offer the switch, so this is
   *  read by exactly those two. */
  typingIndicator: boolean
  /** Whether a cold (re)connect announces itself in the chat the instance
   *  talks to. Off by default: an operator who wants the notice turns it on,
   *  and an automatic transport reconnect never announces — a flapping socket
   *  would otherwise turn the notice into spam. */
  gatewayRestartNotification: boolean
  /** The chat this instance last spoke in, written as it changes. The
   *  in-memory map dies with the process, so a notice posted after a restart
   *  (and the console's send with no chat named) reads the destination here. */
  lastChatId?: string
  /** How long a relayed approval/ask waits for a chat reply, in minutes. Past
   *  it the park settles as a refusal instead of holding the turn open for
   *  someone who has gone to sleep. Unset → the transport's own default. */
  parkTimeoutMinutes?: number
  /** Answer a voice message with a synthesized voice message (Hermes
   *  `voice.auto_tts`, base.py:1924). Off by default: it is opt-in there too.
   *  The `/voice` command's mode outranks it; this is the config default that
   *  applies while a chat has no mode of its own. */
  autoTts: boolean
  /** Transcribe a voice message that arrives so the agent reads it instead of
   *  a placeholder (Hermes `stt_enabled`, config.py:595). On by default there
   *  too; a model the machine has never downloaded is fetched on first use. */
  sttEnabled: boolean
  /** Echo the raw transcript back into the chat as its own short message, so
   *  the sender sees what was heard (Hermes `stt_echo_transcripts`). */
  sttEchoTranscripts: boolean
  /** What the `/voice` command set, per chat (Hermes `_voice_mode`,
   *  run_voice.py:42 — its key is `<profile>:<platform>:<chat_id>`, and the
   *  instance entry is already the profile+platform half of that). A chat
   *  absent from the map follows `autoTts` above. */
  voiceModes?: Record<string, VoiceMode>
  extra: Record<string, unknown>
  /** Resolved from `credentialRefs` at connect — never on disk. */
  token?: string
}

export function defaultPlatformConfig(platform: string): PlatformConfig {
  return {
    platform,
    enabled: false,
    credentialRefs: {},
    replyToMode: 'first',
    typingIndicator: true,
    gatewayRestartNotification: false,
    autoTts: false,
    sttEnabled: true,
    sttEchoTranscripts: true,
    extra: {},
  }
}

/** Top-level gateway configuration (config.py GatewayConfig). `platforms` is
 *  keyed by instance id — the id is what every registry, route and adapter
 *  call addresses, so several instances of one type coexist. A lookup by an id
 *  the caller already holds still misses when the instance left the document,
 *  so the value carries `undefined`. */
export interface GatewayConfig {
  platforms: Record<string, PlatformConfig | undefined>
  sessionReset: SessionResetPolicy
}

export function defaultGatewayConfig(): GatewayConfig {
  return { platforms: {}, sessionReset: { ...DEFAULT_RESET_POLICY } }
}

/** Where a message came from (session.py:148 SessionSource). `platform` is the
 *  instance id, so two instances of one adapter type stay distinguishable on
 *  the way back out. Hermes carries a `thread_id` here for its thread-keyed
 *  sessions; lucky has no per-chat identity to key (an instance's chats share
 *  its session), so the field is not part of this port. */
export interface SessionSource {
  platform: string
  chatId: string
  userId?: string
  name?: string
  /** The server a chat belongs to, on the platforms that have that concept —
   *  Hermes reads the same fact off the raw message (`_get_guild_id`,
   *  run_voice.py:132). Only Discord sets it today, for `/voice channel`. */
  guildId?: string
}

/** Full context for a session — injected into the system prompt so the agent
 *  knows where messages come from + where it can deliver (session.py:313). */
export interface SessionContext {
  source: SessionSource
  connectedPlatforms: string[]
  homeChannels: Record<string, HomeChannel>
  sharedMultiUserSession: boolean
  sessionKey: string
  sessionId: string
  createdAt?: number
  updatedAt?: number
}

/** A single delivery target (delivery.py:213). `platform:chat_id[:thread_id]`,
 *  where `platform` is an instance id or a bare adapter type. */
export interface DeliveryTarget {
  platform: string
  chatId?: string
  threadId?: string
  isOrigin: boolean
  isExplicit: boolean
}

/** Parse a delivery target string (delivery.py DeliveryTarget.parse). */
export function parseDeliveryTarget(target: string, origin?: SessionSource): DeliveryTarget {
  const t = target.trim()
  const lower = t.toLowerCase()
  if (lower === 'origin') {
    if (origin) {
      return {
        platform: origin.platform,
        chatId: origin.chatId,
        isOrigin: true,
        isExplicit: false,
      }
    }
    return { platform: 'local', isOrigin: true, isExplicit: false }
  }
  if (lower === 'local') return { platform: 'local', isOrigin: false, isExplicit: false }
  // platform[:chat_id[:thread_id]]
  const parts = t.split(':')
  const platform = parts[0].toLowerCase()
  if (parts.length === 1) return { platform, isOrigin: false, isExplicit: false }
  const chatId = parts[1]
  const threadId = parts[2]
  return { platform, chatId, threadId, isOrigin: false, isExplicit: true }
}

/** Result of a platform send (base.py SendResult). */
export interface SendResult {
  success: boolean
  messageId?: string
  error?: string
}

/** One media attachment riding an inbound platform message. `data` is the
 *  canonical base64 of the bytes when the adapter could pull them in-band
 *  (image kind only — the durable attachment store admits raster images);
 *  entries without `data` degrade to a text description in the prompt. */
export interface InboundAttachment {
  kind: 'image' | 'voice' | 'video' | 'file'
  mediaType?: string
  name?: string
  data?: string
  url?: string
  /** Platform-provided transcript (QQ `asr_refer_text`) — skips local STT. */
  transcript?: string
}

/** An incoming message from a platform (the gateway's universal inbound
 *  shape every adapter produces for the agent loop). */
export interface InboundMessage {
  source: SessionSource
  text: string
  replyToMessageId?: string
  attachments?: InboundAttachment[]
  raw?: unknown
}
