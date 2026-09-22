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
 *
 *  Advanced Hermes features (voice channels, forum threads, allowed roles,
 *  recovery store, allowed-mentions, embeds) are documented follow-ups. */
import WebSocket from 'ws'
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js'
import type { PlatformConfig, SendResult, InboundAttachment, InboundMessage, SessionSource } from '../types.js'
import { chunkMarkdown } from '../markdown.js'
import { MAX_MEDIA_BYTES, resolveBytes } from '../media.js'
import { deliverReply, dispatchInbound, streamSink } from '../index.js'
import logger from '../logger.js'

const log = logger('gateway:discord')
const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json'
const REST_BASE = 'https://discord.com/api/v10'
/** Gateway intents: GUILD_MESSAGES (1<<9) + MESSAGE_CONTENT (1<<15) +
 *  DIRECT_MESSAGES (1<<12). Hermes adapter.py parity. */
const INTENTS = (1 << 9) | (1 << 15) | (1 << 12)
const MAX_CONTENT_LENGTH = 2000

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
 *  interface covers HELLO, READY and every message event; a handler reads only
 *  the fields its event carries. */
interface DiscordDispatch extends Partial<DiscordMessage> {
  heartbeat_interval?: number
  user?: { username?: string }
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

  constructor(instanceId: string) {
    this.platform = instanceId
  }

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    const token = opts.config.token
    if (!token) {
      log.error('no bot token configured')
      return false
    }
    this.token = token
    this.stopped = false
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
          log.info({ user: payload.d?.user?.username }, 'connected')
          this.connected = true
          done(true)
        } else if (payload.t === 'MESSAGE_CREATE') {
          void this.handleInbound(payload.d as DiscordMessage)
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

  private sendGateway(payload: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload))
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
      // Raster bytes ride in-band (the attachment seam admits them as native
      // image blocks); the CDN read needs no token and expires, so pull now.
      if (kind === 'image') {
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
    }
    const inbound: InboundMessage = {
      source,
      text,
      replyToMessageId: msg.referenced_message?.id,
      ...(attachments.length ? { attachments } : {}),
    }
    try {
      await this.sendTyping(msg.channel_id)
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

  disconnect = (): Promise<void> => {
    this.stopped = true
    this.cleanup()
    return Promise.resolve()
  }

  private cleanup(): void {
    this.connected = false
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
