import { errorMessage } from '@lucky/util-core/errors.js'
/** QQ Bot platform adapter - Hermes `gateway/platforms/qqbot/adapter.py`
 *  `QQAdapter` core-behavior port. Uses OAuth (getAppAccessToken) -> WebSocket
 *  Gateway (same op-code protocol as Discord: HELLO/IDENTIFY/heartbeat) for
 *  inbound + REST API (`api.sgroup.qq.com`) for outbound. Auth header is
 *  `QQBot {access_token}` (not `Bearer`).
 *
 *  Intents (adapter.py:775): C2C_GROUP_AT_MESSAGES(1<<25) |
 *  PUBLIC_GUILD_MESSAGES(1<<30) | DIRECT_MESSAGE(1<<12) | INTERACTION(1<<26).
 *
 *  Config: extra.app_id (or QQ_APP_ID env) + extra.client_secret (or
 *  QQ_CLIENT_SECRET env).
 *
 *  Advanced Hermes features (onboard flow, crypto, guild management, rich
 *  embeds, chunked large-file upload) are follow-ups. */
import WebSocket from 'ws'
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js'
import type { PlatformConfig, SendResult, InboundMessage, InboundAttachment, SessionSource } from '../types.js'
import { chunkMarkdown } from '../markdown.js'
import { deliverReply, dispatchInbound, streamSink } from '../index.js'
import { MAX_MEDIA_BYTES } from '../media.js'
import logger from '../logger.js'

const log = logger('gateway:qqbot')
const REST_BASE = 'https://api.sgroup.qq.com'
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken'
const INTENTS = (1 << 25) | (1 << 30) | (1 << 12) | (1 << 26)
const MAX_CONTENT_LENGTH = 4000
/** QQ's markdown message type — same endpoint as text, different payload key
 *  (`markdown.content` instead of `content`). */
const MSG_TYPE_MARKDOWN = 2
const MSG_TYPE_TEXT = 0
/** Error codes meaning the passive msg_id is no longer usable (expired /
 *  invalid / reply budget exhausted) — the send falls back to an active
 *  message without msg_id. */
const PASSIVE_EXPIRED = /304103|40034005|40034024|40034128/
const IMAGE_MEDIA: Record<string, string | undefined> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

/** Per-chat routing: c2c (DM) -> /v2/users/{openid}/messages; group
 *  (GROUP_AT_MESSAGE_CREATE) -> /v2/groups/{group_openid}/messages; guild
 *  channel (AT_MESSAGE_CREATE) -> the legacy /channels/{id}/messages. */
/** One QQ Bot gateway dispatch. Every field is optional because a single
 *  interface covers READY and every message event; a handler reads only the
 *  fields its event carries. */
interface QQDispatch {
  heartbeat_interval?: number
  content?: string
  id?: string
  channel_id?: string
  group_openid?: string
  user_openid?: string
  author?: { id?: string; username?: string }
  attachments?: readonly QQAttachment[]
  /** READY only — the bot's own identity. */
  user?: { username?: string }
}

/** One gateway frame — the envelope every dispatch rides in. */
interface QQGatewayFrame {
  op: number
  t?: string
  s?: number
  d?: QQDispatch
}

/** One entry of a dispatch's `attachments` array. */
interface QQAttachment {
  url?: string
  filename?: string
  content_type?: string
}

interface ChatRoute {
  type: 'c2c' | 'group' | 'guild'
  id: string
}

export class QQBotAdapter implements BasePlatformAdapter {
  readonly kind = 'qqbot'
  readonly displayName = 'QQ Bot'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private appId!: string
  private clientSecret!: string
  /** Whether replies go out as QQ's markdown type (adapter.py:208,
   *  `extra.markdown_support`, on unless turned off). */
  private markdownSupport = true
  private accessToken: string | null = null
  private tokenExpiresAt = 0
  private ws: WebSocket | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private seq: number | null = null
  private connected = false
  /** Set while an intentional disconnect runs, or once a death is reported:
   *  neither is a second transport death. */
  private stopped = false
  /** Whether the last heartbeat is still unacknowledged — the gateway closes a
   *  connection whose heartbeats go unacked, and a half-open socket never
   *  reports the close itself. */
  private awaitingAck = false

  constructor(instanceId: string) {
    this.platform = instanceId
  }
  private chatRoutes = new Map<string, ChatRoute>()
  /** Latest inbound message id per chat — the passive-reply msg_id (5-min
   *  window; each reply bumps msg_seq so identical ids never dedupe-collide). */
  private passive = new Map<string, { msgId: string; seq: number }>()

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    this.appId = (opts.config.extra.app_id as string) || process.env.QQ_APP_ID || ''
    this.clientSecret = (opts.config.extra.client_secret as string) || process.env.QQ_CLIENT_SECRET || ''
    if (!this.appId || !this.clientSecret) {
      log.error('app_id/client_secret not configured')
      return false
    }
    this.markdownSupport = opts.config.extra.markdown_support !== false
    // 1. Get access_token (OAuth).
    const ok = await this.refreshToken()
    if (!ok) return false
    // 2. Get WebSocket gateway URL.
    let gatewayUrl: string
    try {
      const res = await fetch(`${REST_BASE}/gateway/bot`, { headers: { Authorization: `QQBot ${this.accessToken}` } })
      const json = (await res.json()) as { url?: string }
      if (!json.url) {
        log.error('no gateway URL')
        return false
      }
      gatewayUrl = json.url
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'gateway URL fetch failed')
      return false
    }
    // 3. Open WebSocket.
    this.stopped = false
    return new Promise<boolean>((resolve) => {
      let resolved = false
      const done = (ok: boolean) => {
        if (!resolved) {
          resolved = true
          resolve(ok)
        }
      }
      try {
        this.ws = new WebSocket(gatewayUrl)
        this.ws.on('open', () => { log.info('gateway ws open') })
        this.ws.on('message', (data: WebSocket.RawData) => {
          try {
            const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
            void this.onGatewayMessage(JSON.parse(buf.toString('utf8')) as QQGatewayFrame, done)
          } catch (e) {
            log.warn({ err: errorMessage(e) }, 'ws parse failed')
          }
        })
        this.ws.on('close', (code: number) => {
          log.info({ code }, 'ws closed')
          this.cleanup()
          this.reportLost(`gateway ws closed (${code})`)
        })
        this.ws.on('error', (err: Error) => {
          log.error({ err: err.message }, 'ws error')
          done(false)
        })
        setTimeout(() => { done(this.connected) }, 15_000)
      } catch {
        done(false)
      }
    })
  }

  /** OAuth: POST getAppAccessToken {appId, clientSecret} -> access_token (adapter.py:426). */
  private async refreshToken(): Promise<boolean> {
    try {
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: this.appId, clientSecret: this.clientSecret }),
      })
      const json = (await res.json()) as { access_token?: string; expires_in?: number }
      if (!json.access_token) {
        log.error('no access_token in response')
        return false
      }
      this.accessToken = json.access_token
      this.tokenExpiresAt = Date.now() + (json.expires_in ?? 7200) * 1000
      return true
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'token fetch error')
      return false
    }
  }

  /** Gateway message: HELLO -> IDENTIFY, DISPATCH -> events, heartbeat (same as Discord). */
  private async onGatewayMessage(payload: QQGatewayFrame, done: (ok: boolean) => void): Promise<void> {
    if (payload.s != null) this.seq = payload.s
    switch (payload.op) {
      case 10: {
        // HELLO
        const interval = payload.d?.heartbeat_interval ?? 41250
        this.heartbeatTimer = setInterval(() => {
          if (this.awaitingAck) {
            this.reportLost('heartbeat not acknowledged')
            return
          }
          this.awaitingAck = true
          this.sendGateway({ op: 1, d: this.seq })
        }, interval)
        this.heartbeatTimer.unref()
        // Token refresh before IDENTIFY if close to expiry.
        if (Date.now() > this.tokenExpiresAt - 60_000) await this.refreshToken()
        this.sendGateway({
          op: 2,
          d: {
            token: `QQBot ${this.accessToken}`,
            intents: INTENTS,
            properties: { os: process.platform, browser: 'lucky', device: 'lucky' },
            shard: [0, 1],
          },
        })
        break
      }
      case 0: // DISPATCH
        if (payload.t === 'READY') {
          log.info({ user: payload.d?.user?.username }, 'connected')
          this.connected = true
          done(true)
        } else if (
          payload.t === 'C2C_MESSAGE_CREATE' ||
          payload.t === 'GROUP_AT_MESSAGE_CREATE' ||
          payload.t === 'DIRECT_MESSAGE_CREATE' ||
          payload.t === 'AT_MESSAGE_CREATE'
        ) {
          if (payload.d) void this.handleInbound(payload.t, payload.d)
        }
        break
      case 11:
        this.awaitingAck = false
        break // HEARTBEAT_ACK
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

  /** Parse an inbound QQ event -> InboundMessage (adapter.py:961 _on_message
   *  parity). Rich media rides d.attachments (content_type-discriminated); a
   *  media-only message carries no synthetic text — admitted images become
   *  the turn's content blocks, exactly like a dsh-native image prompt. */
  private async handleInbound(eventType: string, d: QQDispatch): Promise<void> {
    const isGuild = eventType === 'AT_MESSAGE_CREATE'
    const isC2C = eventType === 'C2C_MESSAGE_CREATE' || eventType === 'DIRECT_MESSAGE_CREATE'
    const chatId = isC2C ? (d.author?.id ?? d.user_openid) : (d.channel_id ?? d.group_openid)
    const attachments = await this.toAttachments(d)
    const text = (d.content ?? '').trim()
    if (!chatId || (!text && !attachments.length)) return
    // Cache the route so send()/sendImage() know the endpoint family.
    const route: ChatRoute = { type: isGuild ? 'guild' : isC2C ? 'c2c' : 'group', id: chatId }
    this.chatRoutes.set(route.id, route)
    if (d.id) this.passive.set(route.id, { msgId: d.id, seq: 0 })
    const source: SessionSource = {
      platform: this.platform,
      chatId: route.id,
      userId: d.author?.id ?? d.user_openid,
      name: d.author?.username ?? route.id,
    }
    const inbound: InboundMessage = {
      source,
      text,
      replyToMessageId: d.id ? d.id : undefined,
      ...(attachments.length ? { attachments } : {}),
    }
    try {
      const sink = streamSink(inbound)
      const reply = await dispatchInbound(inbound, sink.onDelta)
      if (reply) await deliverReply(inbound, reply, sink)
    } catch (e) {
      log.error({ err: errorMessage(e), chatId: route.id }, 'inbound handling failed')
    }
  }

  /** Map the event's attachments array to the gateway shape. Raster images
   *  with a fetchable URL are pulled in-band (8MB cap); everything else keeps
   *  its URL for the prompt placeholder. */
  private async toAttachments(d: QQDispatch): Promise<InboundAttachment[]> {
    const raw = Array.isArray(d.attachments) ? (d.attachments as readonly (QQAttachment | undefined)[]) : []
    const out: InboundAttachment[] = []
    for (const a of raw) {
      const url = typeof a?.url === 'string' && /^https?:\/\//i.test(a.url) ? a.url : undefined
      const name = typeof a?.filename === 'string' && a.filename ? a.filename : undefined
      const ct = (a?.content_type ?? '').toLowerCase()
      const ext = name?.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : ''
      const mediaType = IMAGE_MEDIA[ext] ?? (ct.startsWith('image/') ? ct : undefined)
      const kind: InboundAttachment['kind'] =
        mediaType || ct.startsWith('image')
          ? 'image'
          : /audio|voice|silk/.test(ct) || ext === 'silk' || ext === 'amr'
            ? 'voice'
            : ct.startsWith('video') || ext === 'mp4'
              ? 'video'
              : 'file'
      const att: InboundAttachment = {
        kind,
        ...(mediaType ? { mediaType } : {}),
        ...(name ? { name } : {}),
        ...(url ? { url } : {}),
      }
      if (kind === 'image' && mediaType && url) {
        try {
          const buf = Buffer.from(await (await fetch(url)).arrayBuffer())
          if (buf.length && buf.length <= MAX_MEDIA_BYTES) att.data = buf.toString('base64')
        } catch {
          log.debug({ url }, 'attachment download failed — placeholder stays')
        }
      }
      out.push(att)
    }
    return out
  }

  /** REST send: c2c -> POST /v2/users/{id}/messages; group ->
   *  POST /v2/groups/{group_openid}/messages (the official v2 group endpoint);
   *  guild channel -> legacy /channels/{id}/messages. Replies prefer the
   *  passive msg_id and fall back to an active message once it lapses
   *  (adapter.py:2472). A reply longer than the cap is split, not cut. */
  send = async (chatId: string, content: string, _replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim() || !this.accessToken) {
      return { success: !content.trim(), error: !this.accessToken ? 'no token' : undefined }
    }

    const route = this.chatRoutes.get(chatId) ?? { type: 'group' as const, id: chatId }
    let last: SendResult = { success: false, error: 'empty reply' }
    for (const chunk of chunkMarkdown(content, MAX_CONTENT_LENGTH)) {
      last =
        route.type === 'guild'
          ? await this.postJson(`/channels/${route.id}/messages`, { content: chunk })
          : await this.sendRouted(route, this.textBody(chunk))
      if (!last.success) return last
    }
    return last
  }

  /** One chunk's body (adapter.py:2740 `_build_text_body`): QQ's markdown type
   *  when the platform renders markdown, plain text otherwise. Guild channels
   *  have no markdown variant. */
  private textBody(content: string): Record<string, unknown> {
    return this.markdownSupport
      ? { markdown: { content }, msg_type: MSG_TYPE_MARKDOWN }
      : { content, msg_type: MSG_TYPE_TEXT }
  }

  /** Rich media: official v2 URL upload (the platform downloads and re-hosts
   *  the source; local bytes have no upload endpoint and fail here — the
   *  delivery wrapper keeps the reference as text), then a msg_type=7 send
   *  carrying the returned file_info. */
  sendImage = async (
    chatId: string,
    _image: Buffer | string,
    _caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    if (!this.accessToken) return { success: false, error: 'no token' }
    const source = typeof metadata?.source === 'string' ? metadata.source : ''
    if (!/^https?:\/\//i.test(source)) {
      return { success: false, error: 'qqbot rich media upload accepts a public URL source only' }
    }
    const route = this.chatRoutes.get(chatId) ?? { type: 'group' as const, id: chatId }
    if (route.type === 'guild') {
      return { success: false, error: 'guild channel media upload is not supported by this adapter' }
    }
    const uploadPath = route.type === 'c2c' ? `/v2/users/${route.id}/files` : `/v2/groups/${route.id}/files`
    try {
      const res = await fetch(`${REST_BASE}${uploadPath}`, {
        method: 'POST',
        headers: { Authorization: `QQBot ${this.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_type: metadata?.document ? 4 : 1,
          url: source,
          srv_send_msg: false,
          ...(typeof metadata?.fileName === 'string' && metadata.fileName ? { file_name: metadata.fileName } : {}),
        }),
      })
      if (!res.ok) return { success: false, error: `QQ upload ${res.status}: ${(await res.text()).slice(0, 200)}` }
      const json = (await res.json()) as { file_info?: string }
      if (!json.file_info) return { success: false, error: 'upload returned no file_info' }
      return await this.sendRouted(route, { msg_type: 7, media: { file_info: json.file_info } })
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** POST to the route's v2 messages endpoint, preferring the passive reply
   *  (msg_id + per-reply msg_seq) and degrading to an active message when the
   *  passive window has lapsed. */
  private async sendRouted(route: ChatRoute, body: Record<string, unknown>): Promise<SendResult> {
    const path = route.type === 'c2c' ? `/v2/users/${route.id}/messages` : `/v2/groups/${route.id}/messages`
    const passive = this.passive.get(route.id)
    const payload: Record<string, unknown> = { ...body }
    if (passive) {
      payload.msg_id = passive.msgId
      payload.msg_seq = ++passive.seq
    }
    const res = await this.postJson(path, payload)
    if (!res.success && passive && PASSIVE_EXPIRED.test(res.error ?? '')) {
      const active = { ...payload }
      delete active.msg_id
      delete active.msg_seq
      return this.postJson(path, active)
    }
    return res
  }

  private async postJson(path: string, body: Record<string, unknown>): Promise<SendResult> {
    try {
      const res = await fetch(`${REST_BASE}${path}`, {
        method: 'POST',
        headers: { Authorization: `QQBot ${this.accessToken ?? ''}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const err = await res.text()
        return { success: false, error: `QQ ${res.status}: ${err.slice(0, 200)}` }
      }
      const json = (await res.json()) as { id?: string }
      return { success: true, messageId: json.id }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  private sendGateway(payload: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload))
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
