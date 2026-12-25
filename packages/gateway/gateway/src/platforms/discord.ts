import { errorMessage } from '@lucky/util-core/errors.js'
/** Discord platform adapter — Hermes `plugins/platforms/discord/adapter.py`
 *  `DiscordAdapter` core-behavior port. Uses the Discord Gateway WebSocket
 *  (raw, via the `ws` package — no discord.js dependency) for real-time events
 *  + the REST API for sending. This is the closest to the wire, matching the
 *  Hermes adapter's discord.py-backed behavior without an abstraction layer.
 *
 *  Core behaviors ported (Hermes adapter.py):
 *    - connect: Gateway WebSocket → IDENTIFY (token + intents) → READY
 *    - heartbeat loop (interval from HELLO op=10)
 *    - inbound: MESSAGE_CREATE → InboundMessage → gateway dispatchInbound
 *    - send: POST /channels/{id}/messages (REST)
 *    - sendImage/sendVideo/sendDocument: native file attachments (multipart)
 *    - sendVoice: Discord's native voice message (flags 8192 + duration and
 *      waveform), degrading to a plain attachment
 *    - inbound: attachments classified by mime (image/audio/video/file), raster
 *      bytes pulled in-band
 *    - sendTyping: POST /channels/{id}/typing
 *    - disconnect: close the Gateway WebSocket
 *    - voice channels: join one, speak in it, leave, auto-disconnect when idle
 *
 *  Voice runs on `@discordjs/voice`, not on this file's own socket: since DAVE
 *  end-to-end encryption became mandatory the wire is a protocol of its own
 *  (its own WebSocket, UDP hole punching, RTP, opus, an MLS-derived cipher),
 *  and hand-rolling it is not the honest option it is for the text API. The
 *  library talks to this adapter's own Gateway WebSocket through the
 *  `adapterCreator` below, so there is still one connection to Discord.
 *
 *  Advanced Hermes features (forum threads, allowed roles, the audio receive
 *  half, recovery store, allowed-mentions, embeds) remain documented
 *  follow-ups. */
import { Readable } from 'node:stream'
import WebSocket from 'ws'
import {
  AudioPlayerStatus,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  type AudioPlayer,
  type DiscordGatewayAdapterLibraryMethods,
  type VoiceConnection,
} from '@discordjs/voice'
import { decodeToPcm, PCM_RATE } from '@lucky/gateway/voice-audio.js'
import type { BasePlatformAdapter, SendMetadata, VoiceChannelInfo, VoiceChannelRef } from '@lucky/gateway/base-adapter.js'
import type { PlatformConfig, SendResult, InboundAttachment, InboundMessage, SessionSource, VoiceMode } from '@lucky/gateway/types.js'
import { chunkMarkdown } from '@lucky/gateway/markdown.js'
import { MAX_MEDIA_BYTES, resolveBytes } from '@lucky/gateway/media.js'
import { deliverReply, dispatchInbound, streamSink } from '@lucky/gateway/index.js'
import logger from '@lucky/gateway/logger.js'

const log = logger('gateway:discord')
const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json'
const REST_BASE = 'https://discord.com/api/v10'
/** Gateway intents: GUILDS (1<<0) + GUILD_VOICE_STATES (1<<7) so a member's
 *  voice state is visible, then GUILD_MESSAGES (1<<9) + MESSAGE_CONTENT
 *  (1<<15) + DIRECT_MESSAGES (1<<12) for the text half. Hermes adapter.py
 *  parity — discord.py asks for guilds + voice_states too. */
const INTENTS = (1 << 0) | (1 << 7) | (1 << 9) | (1 << 15) | (1 << 12)
const MAX_CONTENT_LENGTH = 2000
/** How long a voice handshake may take before the join is a failure
 *  (discord.py's own connect wait). */
const VOICE_READY_TIMEOUT_MS = 20_000
/** Voice-channel inactivity timeout in seconds; 0 disables it (Hermes
 *  `VOICE_TIMEOUT`, adapter.py:1017). */
const VOICE_TIMEOUT = 300
/** Playback wait: the configured floor, or the clip's own length plus padding
 *  (adapter.py:1019 `PLAYBACK_TIMEOUT` / `PLAYBACK_TIMEOUT_PADDING`). */
const PLAYBACK_TIMEOUT = 120
const PLAYBACK_TIMEOUT_PADDING = 30

interface DiscordMessage {
  id: string
  channel_id: string
  author: { id: string; username: string; bot?: boolean }
  content: string
  guild_id?: string
  referenced_message?: { id: string }
  attachments?: Array<{ id: string; filename: string; content_type?: string; url: string }>
}

/** One gateway payload dispatch. Every field is optional because a single
 *  interface covers HELLO, READY and every event shape; a handler reads only
 *  the fields its event carries. */
interface DiscordDispatch extends Omit<Partial<DiscordMessage>, 'channel_id'> {
  heartbeat_interval?: number
  user?: { id?: string; username?: string }
  /** READY — the session the voice handshake authenticates with. */
  session_id?: string
  /** VOICE_STATE_UPDATE — the member whose voice state moved. A voice state
   *  carries a null channel once the member leaves it. */
  user_id?: string
  channel_id?: string | null
  deaf?: boolean
  mute?: boolean
  self_deaf?: boolean
  self_mute?: boolean
  self_video?: boolean
  suppress?: boolean
  request_to_speak_timestamp?: string | null
  /** VOICE_SERVER_UPDATE — where the voice gateway for this guild lives. */
  token?: string
  endpoint?: string | null
  /** GUILD_CREATE — every member already in a voice channel at boot. */
  voice_states?: Array<{ user_id: string; channel_id: string | null }>
}

/** The two voice packets a connection waits for, in the shape it reads them.
 *  A voice state carries more than the channel the handshake needs; the rest
 *  rides through as Discord sent it. */
interface VoiceStatePacket {
  guild_id: string
  channel_id: string | null
  user_id: string
  session_id: string
  deaf: boolean
  mute: boolean
  self_deaf: boolean
  self_mute: boolean
  self_video: boolean
  suppress: boolean
  request_to_speak_timestamp: string | null
}

interface VoiceServerPacket {
  token: string
  guild_id: string
  endpoint: string | null
}

/** What the voice library needs back from this adapter's own Gateway socket:
 *  the dispatches it waits for, and the destroy notice (discord.js wires this
 *  inside its client; a raw gateway wires it here). */
interface VoiceGatewayLink {
  onVoiceStateUpdate(packet: VoiceStatePacket): void
  onVoiceServerUpdate(packet: VoiceServerPacket): void
  destroy(): void
}

/** One `extra` integer setting, clamped to its floor; anything unreadable
 *  keeps the default (Hermes `_load_discord_int_config`, adapter.py:3370). */
function intSetting(raw: unknown, fallback: number, minimum: number): number {
  const value = typeof raw === 'number' ? raw : Number.parseInt(typeof raw === 'string' ? raw : '', 10)
  return Number.isFinite(value) ? Math.max(minimum, Math.trunc(value)) : fallback
}


/** One gateway payload envelope, `d` carrying the per-op dispatch. */
interface DiscordGatewayFrame {
  op: number
  t?: string
  s?: number
  d?: DiscordDispatch
}

export class DiscordAdapter implements BasePlatformAdapter {
  readonly kind = 'discord'
  readonly displayName = 'Discord'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private token!: string
  private ws: WebSocket | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private seq: number | null = null
  private connected = false
  /** Set while an intentional disconnect runs: its own close event is not a
   *  transport death. */
  private stopped = false
  /** Whether the last heartbeat is still unacknowledged — Discord closes a
   *  connection whose heartbeats go unacked, and a half-open socket never
   *  reports the close itself. */
  private awaitingAck = false
  /** The bot's own user id, from READY: a voice state is ours by that id. */
  private selfUserId = ''
  /** Whether an inbound message lights the typing indicator — the switch the
   *  console offers for the platforms whose adapter implements sendTyping. */
  private typingEnabled = true

  /** Guild → member id → the voice channel that member is in. Seeded from
   *  `GUILD_CREATE.voice_states` and moved by every `VOICE_STATE_UPDATE` —
   *  what `getUserVoiceChannel` reads (Hermes reads it off discord.py's own
   *  member cache, adapter.py:3690). */
  private voiceStates = new Map<string, Map<string, string>>()
  /** Guild → the live voice connection (Hermes `_voice_clients`). */
  private voiceConnections = new Map<string, VoiceConnection>()
  /** Guild → the chat the join was asked from: where the inactivity notice
   *  posts (Hermes `_voice_text_channels`). */
  private voiceTextChannels = new Map<string, string>()
  /** Guild → what the voice library wants sent on this adapter's Gateway
   *  socket, and what it must hear back. */
  private voiceLinks = new Map<string, VoiceGatewayLink>()
  /** Guild → the player speaking into that connection. */
  private voicePlayers = new Map<string, AudioPlayer>()
  /** Guild → the pending inactivity deadline. */
  private voiceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private voiceTimeoutSeconds = VOICE_TIMEOUT
  private playbackTimeoutSeconds = PLAYBACK_TIMEOUT

  /** The chat whose `/voice` mode the inactivity timer consults before it
   *  disconnects — an explicit `off` means stay (adapter.py:3730). */
  voiceModeGetter?: (chatId: string) => Promise<VoiceMode | undefined>
  /** Raised once the inactivity timer has disconnected, so the gateway can
   *  clear that chat's voice mode (run_voice.py:198). */
  onVoiceDisconnect?: (chatId: string) => void

  constructor(instanceId: string) {
    this.platform = instanceId
  }

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    const token = opts.config.token
    this.typingEnabled = opts.config.typingIndicator
    if (!token) {
      log.error('no bot token configured')
      return false
    }
    this.token = token
    this.stopped = false
    this.voiceTimeoutSeconds = intSetting(
      opts.config.extra.voice_channel_inactivity_timeout_seconds,
      VOICE_TIMEOUT,
      0,
    )
    this.playbackTimeoutSeconds = intSetting(
      opts.config.extra.voice_playback_timeout_seconds,
      PLAYBACK_TIMEOUT,
      1,
    )
    return new Promise<boolean>((resolve) => {
      let resolved = false
      const done = (ok: boolean): void => {
        if (!resolved) {
          resolved = true
          resolve(ok)
        }
      }
      try {
        this.ws = new WebSocket(GATEWAY_URL)
        this.ws.on('open', () => { log.info('gateway ws open') })
        this.ws.on('message', (data: WebSocket.RawData) => {
          try {
            const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
            this.onGatewayMessage(JSON.parse(buf.toString('utf8')) as DiscordGatewayFrame, done)
          } catch (e) {
            log.warn({ err: errorMessage(e) }, 'gateway message parse failed')
          }
        })
        this.ws.on('close', (code: number) => {
          log.info({ code }, 'gateway ws closed')
          this.cleanup()
          this.reportLost(`gateway ws closed (${code})`)
        })
        this.ws.on('error', (err: Error) => {
          log.error({ err: err.message }, 'gateway ws error')
          done(false)
        })
        // Timeout: if READY doesn't arrive in 15s, fail.
        setTimeout(() => { done(this.connected) }, 15_000)
      } catch (e) {
        log.error({ err: errorMessage(e) }, 'connect failed')
        done(false)
      }
    })
  }

  /** Process one Gateway payload (op + t + d). Handles HELLO, DISPATCH,
   *  HEARTBEAT_ACK, and the IDENTIFY/READY handshake. */
  private onGatewayMessage(payload: DiscordGatewayFrame, done: (ok: boolean) => void): void {
    if (payload.s != null) this.seq = payload.s
    switch (payload.op) {
      case 10: {
        // HELLO → start heartbeat + identify
        const interval = payload.d?.heartbeat_interval ?? 41250
        this.startHeartbeat(interval)
        this.sendGateway({
          op: 2,
          d: {
            token: this.token,
            intents: INTENTS,
            properties: { os: process.platform, browser: 'lucky', device: 'lucky' },
          },
        })
        break
      }
      case 0: // DISPATCH
        if (payload.t === 'READY') {
          this.selfUserId = payload.d?.user?.id ?? ''
          log.info({ user: payload.d?.user?.username }, 'connected')
          this.connected = true
          done(true)
        } else if (payload.t === 'MESSAGE_CREATE') {
          void this.handleInbound(payload.d as DiscordMessage)
        } else if (payload.t === 'GUILD_CREATE') {
          this.seedVoiceStates(payload.d as DiscordDispatch)
        } else if (payload.t === 'VOICE_STATE_UPDATE') {
          this.handleVoiceState(payload.d as DiscordDispatch)
        } else if (payload.t === 'VOICE_SERVER_UPDATE') {
          this.handleVoiceServer(payload.d as DiscordDispatch)
        }
        break
      case 11:
        this.awaitingAck = false
        break // HEARTBEAT_ACK — heartbeat is alive
      case 1:
        this.sendGateway({ op: 1, d: this.seq })
        break // server-requested heartbeat
      case 7:
      case 9:
        // The gateway asking us to reconnect / invalidating the session: the
        // transport says this connection is over.
        this.reportLost(payload.op === 7 ? 'gateway requested a reconnect' : 'gateway invalidated the session')
        break
    }
  }

  /** Surface a transport death to the gateway, once per connection; a no-op
   *  once the connection is being torn down on purpose. */
  private reportLost(reason: string): void {
    if (this.stopped) return
    this.stopped = true
    this.onTransportLost?.(reason)
  }

  private startHeartbeat(intervalMs: number): void {
    this.heartbeatTimer = setInterval(() => {
      if (this.awaitingAck) {
        this.reportLost('heartbeat not acknowledged')
        return
      }
      this.awaitingAck = true
      this.sendGateway({ op: 1, d: this.seq })
    }, intervalMs)
    this.heartbeatTimer.unref()
  }

  /** Send one payload on the Gateway socket. False when it did not go out —
   *  the voice library reads that as the connection being unusable. */
  private sendGateway(payload: Record<string, unknown>): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(payload))
    return true
  }

  /** Seed a guild's voice states from the payload that carries them all: a
   *  member already sitting in a channel when the bot boots emits no update of
   *  their own, and `/voice channel` has to find them in one. */
  private seedVoiceStates(d: DiscordDispatch): void {
    if (!d.id) return
    const states = new Map<string, string>()
    for (const state of d.voice_states ?? []) {
      if (state.channel_id) states.set(state.user_id, state.channel_id)
    }
    this.voiceStates.set(d.id, states)
  }

  /** One member's voice state moved: keep the cache current, and hand our own
   *  state to the voice connection waiting for it. */
  private handleVoiceState(d: DiscordDispatch): void {
    const guildId = d.guild_id
    const userId = d.user_id
    if (!guildId || !userId) return
    let states = this.voiceStates.get(guildId)
    if (!states) this.voiceStates.set(guildId, (states = new Map<string, string>()))
    if (d.channel_id) states.set(userId, d.channel_id)
    else states.delete(userId)
    if (userId !== this.selfUserId) return
    this.voiceLinks.get(guildId)?.onVoiceStateUpdate({
      guild_id: guildId,
      channel_id: d.channel_id ?? null,
      user_id: userId,
      session_id: d.session_id ?? '',
      deaf: d.deaf ?? false,
      mute: d.mute ?? false,
      self_deaf: d.self_deaf ?? false,
      self_mute: d.self_mute ?? false,
      self_video: d.self_video ?? false,
      suppress: d.suppress ?? false,
      request_to_speak_timestamp: d.request_to_speak_timestamp ?? null,
    })
  }

  /** The voice gateway for a guild is where the connection must go; only the
   *  connection that asked for this guild hears it. */
  private handleVoiceServer(d: DiscordDispatch): void {
    if (!d.guild_id || !d.token || !d.endpoint) return
    this.voiceLinks.get(d.guild_id)?.onVoiceServerUpdate({
      token: d.token,
      guild_id: d.guild_id,
      endpoint: d.endpoint,
    })
  }

  /** MESSAGE_CREATE → InboundMessage → agent. Hermes _on_message parity.
   *  Discord attachments ride as URL-only descriptors (the gateway degrades
   *  them to prompt text links — the CDN url needs no token to read). */
  private async handleInbound(msg: DiscordMessage): Promise<void> {
    if (msg.author.bot) return // ignore bot messages (self-loop prevention)
    const attachments: InboundAttachment[] = []
    for (const a of msg.attachments ?? []) {
      const contentType = (a.content_type ?? '').toLowerCase()
      // Hermes adapter.py:5797 — image/* is an image, audio/* is audio, the
      // rest is a file; a video's own mime keeps its kind so the prompt names
      // what actually arrived.
      const kind: InboundAttachment['kind'] = contentType.startsWith('image/')
        ? 'image'
        : contentType.startsWith('audio/')
          ? 'voice'
          : contentType.startsWith('video/')
            ? 'video'
            : 'file'
      const att: InboundAttachment = { kind, mediaType: a.content_type, name: a.filename, url: a.url }
      // Raster and voice bytes ride in-band (the attachment seam admits an
      // image as a native image block; a voice note is what the recognizer
      // decodes); the CDN read needs no token and expires, so pull now.
      if (kind === 'image' || kind === 'voice') {
        try {
          const res = await fetch(a.url)
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer())
            if (buf.length && buf.length <= MAX_MEDIA_BYTES) att.data = buf.toString('base64')
          }
        } catch (e) {
          log.debug({ err: errorMessage(e) }, 'attachment pull failed — placeholder stays')
        }
      }
      attachments.push(att)
    }
    const text = msg.content.trim()
    if (!text && !attachments.length) return
    const source: SessionSource = {
      platform: this.platform,
      chatId: msg.channel_id,
      userId: msg.author.id,
      name: msg.author.username,
      // The server the chat is in — what `/voice channel` resolves the caller's
      // voice channel by (hermes reads it off the raw message, run_voice.py:132).
      ...(msg.guild_id ? { guildId: msg.guild_id } : {}),
    }
    const inbound: InboundMessage = {
      source,
      text,
      replyToMessageId: msg.referenced_message?.id,
      ...(attachments.length ? { attachments } : {}),
    }
    try {
      if (this.typingEnabled) await this.sendTyping(msg.channel_id)
      const sink = streamSink(inbound)
      const reply = await dispatchInbound(inbound, sink.onDelta)
      if (reply) await deliverReply(inbound, reply, sink)
    } catch (e) {
      log.error({ err: errorMessage(e), channelId: msg.channel_id }, 'inbound handling failed')
      await this.send(msg.channel_id, `[error: ${errorMessage(e)}]`).catch(() => {})
    }
  }

  /** REST: POST /channels/{id}/messages (Hermes adapter.py:3026 send parity).
   *  Discord caps content at 2000 chars; splits into chunks. */
  send = async (chatId: string, content: string, _replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim()) return { success: true }
    try {
      const chunks = chunkMarkdown(content, MAX_CONTENT_LENGTH)
      let lastId: string | undefined
      for (const chunk of chunks) {
        const res = await fetch(`${REST_BASE}/channels/${chatId}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bot ${this.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: chunk }),
        })
        if (!res.ok) {
          const body = await res.text()
          return { success: false, error: `Discord ${res.status}: ${body.slice(0, 200)}` }
        }
        const json = (await res.json()) as { id: string }
        lastId = json.id
      }
      return { success: true, messageId: lastId }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** REST: POST /channels/{id}/typing (adapter.py:5147 send_typing parity). */
  sendTyping = async (chatId: string): Promise<void> => {
    try {
      await fetch(`${REST_BASE}/channels/${chatId}/typing`, {
        method: 'POST',
        headers: { Authorization: `Bot ${this.token}` },
      })
    } catch {
      /* non-fatal */
    }
  }


  /** One multipart attachment post: files[0] carries the bytes, payload_json
   *  the caption and whatever the send needs (Hermes `_send_file_attachment`).
   *  `extra` merges into that payload — the voice-message flag rides there. */
  private async postAttachment(
    chatId: string,
    bytes: Uint8Array,
    name: string,
    caption?: string,
    extra?: Record<string, unknown>,
  ): Promise<SendResult> {
    try {
      const form = new FormData()
      form.append(
        'payload_json',
        JSON.stringify({
          content: (caption ?? '').slice(0, MAX_CONTENT_LENGTH),
          attachments: [{ id: 0, filename: name }],
          ...extra,
        }),
      )
      form.append('files[0]', new Blob([bytes]), name)
      const res = await fetch(`${REST_BASE}/channels/${chatId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bot ${this.token}` },
        body: form,
      })
      if (!res.ok) return { success: false, error: `Discord ${res.status}: ${(await res.text()).slice(0, 200)}` }
      const json = (await res.json()) as { id: string }
      return { success: true, messageId: json.id }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** An image (or, with `metadata.document`, any file) as a native attachment —
   *  Discord renders raster attachments inline (Hermes adapter_media.py:411). */
  sendImage = async (
    chatId: string,
    image: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const bytes = await resolveBytes(image)
      const name = (metadata?.fileName as string | undefined) ?? (metadata?.document === true ? 'file' : 'image.png')
      return await this.postAttachment(chatId, bytes, name, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** Audio as a native voice message, else a plain attachment (Hermes
   *  adapter_media.py:277). The native path posts the same message with Discord's
   *  voice flag (8192) plus a duration and waveform payload; anything Discord
   *  refuses degrades to the attachment, which still delivers the audio. */
  sendVoice = async (
    chatId: string,
    audio: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const bytes = await resolveBytes(audio)
      const name = (metadata?.fileName as string | undefined) ?? 'voice-message.ogg'
      // Discord wants a duration; hermes reads it from the OggOpus header and
      // falls back to a length-derived estimate when the container won't say.
      const durationSecs = Math.max(1, Math.round((bytes.length / 2000) * 100) / 100)
      const waveform = Buffer.alloc(256, 128).toString('base64')
      const native = await this.postAttachment(chatId, bytes, 'voice-message.ogg', caption, {
        flags: 8192,
        attachments: [{ id: '0', filename: 'voice-message.ogg', duration_secs: durationSecs, waveform }],
      })
      if (native.success) return native
      return await this.postAttachment(chatId, bytes, name, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** A local/URL video as a native attachment (Hermes adapter_media.py:438). */
  sendVideo = async (
    chatId: string,
    video: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const bytes = await resolveBytes(video)
      const name = (metadata?.fileName as string | undefined) ?? 'video.mp4'
      return await this.postAttachment(chatId, bytes, name, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** Any file as a native attachment (Hermes adapter_media.py:449). */
  sendDocument = async (
    chatId: string,
    file: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const bytes = await resolveBytes(file)
      const name = (metadata?.fileName as string | undefined) ?? 'file'
      return await this.postAttachment(chatId, bytes, name, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** PATCH /channels/{id}/messages/{mid} (streaming progressive edit). */
  editMessage = async (chatId: string, messageId: string, content: string): Promise<SendResult> => {
    try {
      const res = await fetch(`${REST_BASE}/channels/${chatId}/messages/${messageId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bot ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: content.slice(0, MAX_CONTENT_LENGTH) }),
      })
      if (!res.ok) return { success: false, error: `Discord ${res.status}: ${(await res.text()).slice(0, 200)}` }
      return { success: true, messageId }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  // --- Voice channels (Hermes adapter.py:3546-3788) ---

  /** Join a voice channel, or move to another one — the voice library reuses
   *  the guild's live connection for both (adapter.py:3546). `textChannelId`
   *  is the chat the join came from: the inactivity notice posts there.
   *  False when the handshake failed or Discord took too long. */
  joinVoiceChannel = async (guildId: string, channelId: string, textChannelId?: string): Promise<boolean> => {
    try {
      const connection = joinVoiceChannel({
        guildId,
        channelId,
        // A muted or deafened bot cannot speak, which is the whole point here.
        selfMute: false,
        selfDeaf: false,
        adapterCreator: methods => this.createVoiceAdapter(guildId, methods),
      })
      // An error with no listener would take the process down (Node's
      // EventEmitter contract), and the voice tree reports its own faults here.
      connection.on('error', (error) => {
        log.warn({ err: errorMessage(error), guildId }, 'voice connection error')
      })
      this.voiceConnections.set(guildId, connection)
      await entersState(connection, VoiceConnectionStatus.Ready, VOICE_READY_TIMEOUT_MS)
      if (!this.voicePlayers.has(guildId)) {
        const player = createAudioPlayer()
        player.on('error', (error) => {
          log.warn({ err: errorMessage(error), guildId }, 'voice playback error')
        })
        connection.subscribe(player)
        this.voicePlayers.set(guildId, player)
      }
      if (textChannelId) this.voiceTextChannels.set(guildId, textChannelId)
      this.resetVoiceTimeout(guildId)
      log.info({ guildId, channelId }, 'joined voice channel')
      return true
    } catch (e) {
      log.warn({ err: errorMessage(e), guildId, channelId }, 'voice join failed')
      await this.leaveVoiceChannel(guildId)
      return false
    }
  }

  /** Disconnect from the guild's voice channel and drop everything the join
   *  made (adapter.py:3585). Hermes also flushes what its audio receiver had
   *  in flight; there is no receiver here. */
  leaveVoiceChannel = (guildId: string): Promise<void> => {
    this.voiceTextChannels.delete(guildId)
    const connection = this.voiceConnections.get(guildId)
    this.cancelVoiceTimeout(guildId)
    this.voicePlayers.get(guildId)?.stop()
    this.voicePlayers.delete(guildId)
    this.voiceLinks.delete(guildId)
    this.voiceConnections.delete(guildId)
    try {
      connection?.destroy()
    } catch (e) {
      log.debug({ err: errorMessage(e), guildId }, 'voice disconnect threw')
    }
    log.info({ guildId }, 'left voice channel')
    return Promise.resolve()
  }

  /** Speak one clip in the guild's voice channel, resolving when it has been
   *  spoken so successive replies serialize (adapter.py:3617). False when the
   *  bot is not in a channel or the audio could not be decoded — the caller
   *  then delivers the reply some other way instead of losing it. */
  playInVoiceChannel = async (guildId: string, audio: Buffer): Promise<boolean> => {
    const connection = this.voiceConnections.get(guildId)
    const player = this.voicePlayers.get(guildId)
    if (!connection || !player || connection.state.status !== VoiceConnectionStatus.Ready) return false
    // Playback is the activity the timer counts, so suspend it for the clip and
    // re-arm it once the channel is quiet again (adapter.py:3624).
    this.cancelVoiceTimeout(guildId)
    try {
      // Null when ffmpeg could not read the clip: the caller falls back to
      // sending it as a voice message rather than leaving the reply unheard.
      const pcm = await decodeToPcm(audio)
      if (!pcm?.length) return false
      player.play(createAudioResource(Readable.from(pcm), { inputType: StreamType.Raw }))
      // 2 channels × 2 bytes a frame at the rate above — the clip's own length,
      // which Hermes has to probe for (adapter.py:3435).
      const seconds = pcm.length / (PCM_RATE * 4)
      const timeout = Math.max(this.playbackTimeoutSeconds, seconds + PLAYBACK_TIMEOUT_PADDING) * 1000
      await entersState(player, AudioPlayerStatus.Idle, timeout)
      return true
    } catch (e) {
      log.warn({ err: errorMessage(e), guildId }, 'voice playback failed')
      player.stop()
      return false
    } finally {
      this.resetVoiceTimeout(guildId)
    }
  }

  isInVoiceChannel = (guildId: string): boolean =>
    this.voiceConnections.get(guildId)?.state.status === VoiceConnectionStatus.Ready

  /** The voice channel a member is in right now, or undefined when they are in
   *  none (adapter.py:3690 — there it reads discord.py's member cache). */
  getUserVoiceChannel = async (guildId: string, userId: string): Promise<VoiceChannelRef | undefined> => {
    const channelId = this.voiceStates.get(guildId)?.get(userId)
    return channelId ? { id: channelId, name: await this.channelName(channelId) } : undefined
  }

  /** Who is in the bot's voice channel (adapter.py:3757), without the speaking
   *  flags: those come from Hermes' audio receiver, and nothing receives here. */
  getVoiceChannelInfo = async (guildId: string): Promise<VoiceChannelInfo | undefined> => {
    const channelId = this.voiceConnections.get(guildId)?.joinConfig.channelId
    if (!channelId) return undefined
    const present = [...(this.voiceStates.get(guildId) ?? [])]
      .filter(([userId, inChannel]) => inChannel === channelId && userId !== this.selfUserId)
    return {
      channelName: await this.channelName(channelId),
      memberCount: present.length,
      members: await Promise.all(
        present.map(async ([userId]) => ({ userId, displayName: await this.memberName(guildId, userId) })),
      ),
    }
  }

  /** The voice library's half of this adapter: it hands back the packets it
   *  wants on the Gateway socket, and receives the dispatches it is waiting
   *  for (discord.js does this wiring inside its client). */
  private createVoiceAdapter(
    guildId: string,
    methods: DiscordGatewayAdapterLibraryMethods,
  ): { destroy(): void; sendPayload(payload: unknown): boolean } {
    this.voiceLinks.set(guildId, methods)
    return {
      sendPayload: (payload) => {
        const sent = this.sendGateway(payload as Record<string, unknown>)
        if (!sent) this.voiceLinks.delete(guildId)
        return sent
      },
      destroy: () => {
        this.voiceLinks.delete(guildId)
      },
    }
  }

  /** (Re-)arm the auto-disconnect timer: inactivity ends the stay in the
   *  channel (adapter.py:3707). A timeout of 0 leaves the bot there. */
  private resetVoiceTimeout(guildId: string): void {
    this.cancelVoiceTimeout(guildId)
    if (this.voiceTimeoutSeconds <= 0) return
    const timer = setTimeout(() => void this.voiceIdle(guildId), this.voiceTimeoutSeconds * 1000)
    timer.unref()
    this.voiceTimers.set(guildId, timer)
  }

  private cancelVoiceTimeout(guildId: string): void {
    const timer = this.voiceTimers.get(guildId)
    if (timer) clearTimeout(timer)
    this.voiceTimers.delete(guildId)
  }

  /** The inactivity deadline passed: disconnect, tell the gateway so it clears
   *  the chat's voice mode, and say so in that chat (adapter.py:3718). A chat
   *  set to `off` asked to stay — only the bot's own audio counts as activity,
   *  so the timer would otherwise fire on a channel the user is not talking in. */
  private async voiceIdle(guildId: string): Promise<void> {
    this.voiceTimers.delete(guildId)
    const chatId = this.voiceTextChannels.get(guildId)
    if (chatId && (await this.voiceModeGetter?.(chatId)) === 'off') return
    await this.leaveVoiceChannel(guildId)
    if (!chatId) return
    try {
      this.onVoiceDisconnect?.(chatId)
    } catch (e) {
      log.warn({ err: errorMessage(e), chatId }, 'voice disconnect callback failed')
    }
    await this.send(chatId, 'Left voice channel (inactivity timeout).')
  }

  /** A dead Gateway socket takes the voice connections with it: they can send
   *  no op 4 and hear no VOICE_SERVER_UPDATE, so nothing re-establishes them. */
  private teardownVoice(): void {
    for (const guildId of [...this.voiceConnections.keys()]) void this.leaveVoiceChannel(guildId)
  }

  /** One channel's name (`GET /channels/{id}`) — Hermes reads it off the
   *  discord.py channel object it was handed. Unreadable → the id, which still
   *  names the channel to whoever is looking at it. */
  private async channelName(channelId: string): Promise<string> {
    try {
      const res = await fetch(`${REST_BASE}/channels/${channelId}`, {
        headers: { Authorization: `Bot ${this.token}` },
      })
      if (!res.ok) return channelId
      return ((await res.json()) as { name?: string }).name ?? channelId
    } catch {
      return channelId
    }
  }

  /** One member's display name (`GET /guilds/{guild}/members/{user}`), or the
   *  id when Discord will not say — Hermes reads it off the member object. */
  private async memberName(guildId: string, userId: string): Promise<string> {
    try {
      const res = await fetch(`${REST_BASE}/guilds/${guildId}/members/${userId}`, {
        headers: { Authorization: `Bot ${this.token}` },
      })
      if (!res.ok) return userId
      const member = (await res.json()) as { nick?: string | null; user?: { global_name?: string; username?: string } }
      return member.nick ?? member.user?.global_name ?? member.user?.username ?? userId
    } catch {
      return userId
    }
  }

  disconnect = (): Promise<void> => {
    this.stopped = true
    this.cleanup()
    return Promise.resolve()
  }

  private cleanup(): void {
    this.connected = false
    this.teardownVoice()
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
    this.ws = null
  }
}
