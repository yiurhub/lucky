import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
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
 *  Rich media (adapter.py:1519 `_send_media` + chunked_upload.py): an http(s)
 *  source uploads by URL (`POST /v2/{users|groups}/{id}/files`, the platform
 *  fetches it); local bytes take the chunked flow — upload_prepare / PUT parts
 *  to COS / upload_part_finish / `POST .../files {upload_id}` — then a
 *  msg_type=7 message carries the returned file_info.
 *
 *  Advanced Hermes features (onboard flow, crypto, guild management, rich
 *  embeds, voice STT) are follow-ups. */
import WebSocket from 'ws'
import type { BasePlatformAdapter, SendMetadata } from '@lucky/gateway/base-adapter.js'
import type { PlatformConfig, SendResult, InboundMessage, InboundAttachment, SessionSource } from '@lucky/gateway/types.js'
import { chunkMarkdown } from '@lucky/gateway/markdown.js'
import { deliverReply, dispatchInbound, streamSink } from '@lucky/gateway/index.js'
import { MAX_MEDIA_BYTES, silkToWav } from '@lucky/gateway/media.js'
import logger from '@lucky/gateway/logger.js'

const log = logger('gateway:qqbot')
/** Delivery id → arrival time, shared by every adapter instance: a reconnect
 *  can leave an older socket alive, and each of them receives the same QQ
 *  dispatch. A repeated id is the same message, whichever instance saw it. */
const seenMessages = new Map<string, number>()
const REST_BASE = 'https://api.sgroup.qq.com'
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken'

/** QQ's expired/invalid token answers (adapter.py: 401 + the documented codes). */
function invalidToken(status: number, body: string): boolean {
  return status === 401 || /AccessToken无效|AccessToken expired|11244|40011027/i.test(body)
}
const INTENTS = (1 << 25) | (1 << 30) | (1 << 12) | (1 << 26)
const MAX_CONTENT_LENGTH = 4000
/** Hermes qqbot/constants.py: an id stays suppressed for 5 minutes, and the
 *  map is pruned only once it outgrows 1000 entries. */
const DEDUP_WINDOW_MS = 300_000
const DEDUP_MAX_SIZE = 1000
/** QQ's markdown message type — same endpoint as text, different payload key
 *  (`markdown.content` instead of `content`). */
const MSG_TYPE_MARKDOWN = 2
const MSG_TYPE_TEXT = 0
/** Rich-media message type carrying `media.file_info` (constants.py:36). */
const MSG_TYPE_MEDIA = 7
/** `file_type` values of `POST /v2/.../files` (constants.py:38-41). */
const MEDIA_TYPE_IMAGE = 1
const MEDIA_TYPE_VIDEO = 2
const MEDIA_TYPE_VOICE = 3
const MEDIA_TYPE_FILE = 4
/** upload_prepare's daily-quota biz_code vs upload_part_finish's retryable one
 *  (chunked_upload.py:23-24) — both surface inside the API error body. */
const BIZ_DAILY_LIMIT = '40093002'
const BIZ_PART_RETRYABLE = '40093001'
/** Chunked-upload timings/limits (chunked_upload.py:25-33). */
const FILE_UPLOAD_TIMEOUT_MS = 120_000
const PART_PUT_TIMEOUT_MS = 300_000
const PART_PUT_RETRIES = 2
const PART_FINISH_INTERVAL_MS = 1_000
const PART_FINISH_DEFAULT_TIMEOUT_MS = 120_000
const PART_FINISH_MAX_TIMEOUT_MS = 600_000
const COMPLETE_UPLOAD_RETRIES = 2
const COMPLETE_UPLOAD_DELAY_MS = 2_000
const MAX_PART_CONCURRENCY = 10
/** First N bytes hashed as `md5_10m` (chunked_upload.py:34). */
const MD5_10M_SIZE = 10_002_432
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
/** QQ's input-notify message type (hermes constants.py:65) and its timing:
 *  the indicator QQ shows lives 60 s, so a fresh one goes out at most every
 *  50 s (adapter.py:160-161 `_TYPING_INPUT_SECONDS` / `_TYPING_DEBOUNCE_SECONDS`). */
const MSG_TYPE_INPUT_NOTIFY = 6
const TYPING_INPUT_SECONDS = 60
const TYPING_DEBOUNCE_MS = 50_000

/** Voice extensions routed to the voice kind inbound (adapter.py:83). */
const VOICE_EXT = /\.(silk|amr|mp3|wav|ogg|m4a|aac|speex|flac)$/i

/** Magic-byte image type: QQ's content_type can be absent or wrong, and the
 *  host's image block needs a type it can actually admit (Hermes
 *  `base_image_sniff.py` is the same check before its image cache). */
function sniffImageMime(buf: Buffer): string | undefined {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 6) {
    const head = buf.subarray(0, 6).toString('latin1')
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF'
    && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return undefined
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
  /** QQ's own ASR transcript for a voice attachment. */
  asr_refer_text?: string
  /** A WAV rendition QQ offers for voice notes; preferred over SILK. */
  voice_wav_url?: string
}

/** One part of an upload_prepare response (chunked_upload.py:67-71). */
interface UploadPart {
  index: number
  url: string
  blockSize: number
}

/** Parsed upload_prepare response — bare or wrapped in `data`
 *  (chunked_upload.py:83-99 `_parse_prepare_response`). */
interface PrepareResult {
  uploadId: string
  blockSize: number
  parts: UploadPart[]
  concurrency: number
  retryTimeoutMs: number
}

interface ChatRoute {
  type: 'c2c' | 'group' | 'guild'
  id: string
}

/** A chat id QQ never produces — a colon means a pasted "id:token"-style
 *  composite, which QQ's router rejects as a path segment (11300). */
const NOT_A_CHAT_ID = /:/

/** md5 + sha1 + md5_10m for an upload_prepare body, in the wire's keys
 *  (chunked_upload.py:279-292): `md5_10m` hashes only the first MD5_10M_SIZE
 *  bytes, falling back to the full md5 when the payload fits the window. */
function fileHashes(bytes: Buffer): { md5: string; sha1: string; md5_10m: string } {
  const md5 = createHash('md5').update(bytes).digest('hex')
  const sha1 = createHash('sha1').update(bytes).digest('hex')
  const md5_10m = bytes.length > MD5_10M_SIZE
    ? createHash('md5').update(bytes.subarray(0, MD5_10M_SIZE)).digest('hex')
    : md5
  return { md5, sha1, md5_10m }
}

/** Human-readable byte size for error text (chunked_upload.py:258 format_size). */
/** Read one field off a decoded JSON response as a string ('' for anything else). */
function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function humanSize(sizeBytes: number): string {
  let size = sizeBytes
  for (const unit of ['B', 'KB', 'MB', 'GB']) {
    if (size < 1024) return `${size.toFixed(1)} ${unit}`
    size /= 1024
  }
  return `${size.toFixed(1)} TB`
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
  /** Whether an inbound message lights the typing indicator — the console's
   *  switch for the platforms whose adapter implements sendTyping. */
  private typingEnabled = true
  /** Last indicator per chat (QQ drops one inside its 50 s debounce). */
  private typingSentAt = new Map<string, number>()
  private accessToken: string | null = null
  private tokenExpiresAt = 0
  /** Singleflight for token refreshes — one fetch serves every concurrent send. */
  private tokenRefresh: Promise<boolean> | null = null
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
    this.typingEnabled = opts.config.typingIndicator
    // 1. Get access_token (OAuth).
    const ok = await this.refreshToken()
    if (!ok) return false
    // 2. Get WebSocket gateway URL.
    let gatewayUrl: string
    try {
      const res = await fetch(`${REST_BASE}/gateway/bot`, { headers: { Authorization: `QQBot ${this.accessToken}` } })
      const json = (await res.json()) as { url?: string }
      if (!json.url) {
        log.error({ status: res.status, body: JSON.stringify(json).slice(0, 300) }, 'no gateway URL')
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
  /** A valid token, refreshed 60s before expiry (adapter.py:396 `_ensure_token`). */
  private async ensureToken(): Promise<boolean> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt - 60_000) return true
    if (!this.tokenRefresh) {
      this.tokenRefresh = this.refreshToken().finally(() => { this.tokenRefresh = null })
    }
    return this.tokenRefresh
  }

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
    if (this.stopped) return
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
    if (this.stopped) return
    if (d.id) {
      // Hermes adapter `_is_duplicate`: suppress a message id seen inside the
      // window. Reconnects and replacement sockets can deliver one dispatch on
      // more than one connection, which otherwise opens a turn per delivery.
      if (seenMessages.size > DEDUP_MAX_SIZE) {
        const cutoff = Date.now() - DEDUP_WINDOW_MS
        for (const [id, at] of seenMessages) {
          if (at <= cutoff) seenMessages.delete(id)
        }
      }
      if (seenMessages.has(d.id)) {
        log.info({ messageId: d.id }, 'duplicate inbound dispatch ignored')
        return
      }
      seenMessages.set(d.id, Date.now())
    }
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
      if (this.typingEnabled) await this.sendTyping(route.id).catch(() => undefined)
      const sink = streamSink(inbound)
      const reply = await dispatchInbound(inbound, sink.onDelta)
      if (!reply) log.warn({ chatId: route.id }, 'agent turn produced no reply')
      else await deliverReply(inbound, reply, sink)
    } catch (e) {
      log.error({ err: errorMessage(e), chatId: route.id }, 'inbound handling failed')
    }
  }

  /** Map the event's attachments array to the gateway shape (adapter.py:912
   *  `_process_attachments`): QQ media CDN URLs may be protocol-relative
   *  (`//`); voice wins first (`content_type` "voice"/audio/*, or a voice
   *  extension unless `content_type` is an explicit "file" upload), then
   *  image/video, everything else is a file. Raster images with a fetchable
   *  URL are pulled in-band (8MB cap); everything else keeps its URL for the
   *  prompt placeholder. */
  private async toAttachments(d: QQDispatch): Promise<InboundAttachment[]> {
    const raw = Array.isArray(d.attachments) ? (d.attachments as readonly (QQAttachment | undefined)[]) : []
    const out: InboundAttachment[] = []
    for (const a of raw) {
      const href = typeof a?.url === 'string' ? a.url.trim() : ''
      const url = href.startsWith('//') ? `https:${href}` : /^https?:\/\//i.test(href) ? href : undefined
      const name = typeof a?.filename === 'string' && a.filename ? a.filename : undefined
      const ct = (a?.content_type ?? '').toLowerCase()
      const ext = name?.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : ''
      const mediaType = IMAGE_MEDIA[ext] ?? (ct.startsWith('image/') ? ct : undefined)
      const isVoice = ct === 'voice' || ct.startsWith('audio/') || (ct !== 'file' && VOICE_EXT.test(name ?? ''))
      const kind: InboundAttachment['kind'] = isVoice
        ? 'voice'
        : mediaType || ct.startsWith('image')
          ? 'image'
          : ct.startsWith('video')
            ? 'video'
            : 'file'
      const asr = kind === 'voice' && typeof a?.asr_refer_text === 'string'
        ? a.asr_refer_text.trim()
        : ''
      const voiceHref = kind === 'voice' && typeof a?.voice_wav_url === 'string' ? a.voice_wav_url.trim() : ''
      const voiceUrl = voiceHref.startsWith('//') ? `https:${voiceHref}` : voiceHref
      const att: InboundAttachment = {
        kind,
        ...(mediaType ? { mediaType } : {}),
        ...(name ? { name } : {}),
        ...(url ? { url } : {}),
        ...(asr ? { transcript: asr } : {}),
      }
      // Hermes caches every attachment, not just prints its URL: a link to
      // QQ's token-guarded CDN is not something the model can open. Raster and
      // voice become native blocks; files/videos ride as file inputs alongside
      // the text. A platform transcript skips the local STT and needs no bytes.
      const downloadUrl = voiceUrl || url
      if (!asr && downloadUrl) {
        try {
          // QQ's multimedia CDN needs the bot token, or the download answers
          // non-200 (hermes `_qq_media_headers`, adapter.py:1829).
          const res = await this.fetchMedia(downloadUrl)
          const raw = Buffer.from(await res.arrayBuffer())
          let buf: Buffer = raw
          if (kind === 'voice') {
            // QQ names a voice note `*.amr` and sends SILK: decoded here, so
            // the recognizer and the model both get audio something can read.
            try {
              buf = await silkToWav(raw)
            } catch {
              buf = raw
            }
            if (buf !== raw && name) att.name = `${name.replace(/\.[^.]+$/, '')}.wav`
          }
          if (kind === 'image') {
            const sniffed = sniffImageMime(buf)
            if (sniffed) {
              att.kind = 'image'
              att.mediaType = sniffed
            } else {
              // Not a raster the host can admit: the bytes still ride the turn
              // as a file instead of becoming a broken image block.
              att.kind = 'file'
              delete att.mediaType
            }
          }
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
    if (!content.trim()) return { success: true }
    if (!(await this.ensureToken()) || !this.accessToken) return { success: false, error: 'no token' }

    const route = this.routeFor(chatId)
    if (route === null) return { success: false, error: this.notAChatId(chatId) }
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

  /** Resolve the endpoint family for a chat id: the live route inbound
   *  recorded, else c2c — hermes' `_guess_chat_type` fallback (adapter.py:3150
   *  "fallback to 'c2c'"), which is the family a chat with no inbound this
   *  process saw almost always is. Guessing `group` sends a user openid to the
   *  group endpoint, which QQ answers 11255 "请求的资源不存在(用户/群已注销)" —
   *  the failure a boot-time notice hits. A colon-bearing id is rejected here
   *  instead of dying on QQ's router. */
  private routeFor(chatId: string): ChatRoute | null {
    const live = this.chatRoutes.get(chatId)
    if (live) return live
    return NOT_A_CHAT_ID.test(chatId) ? null : { type: 'c2c' as const, id: chatId }
  }

  /** QQ's input-notify (hermes `send_typing`, adapter.py:3072): C2C only —
   *  the group endpoint has no such message — debounced to one per 50 s, and
   *  riding the chat's last inbound msg_id the passive bookkeeping holds. A
   *  failure is swallowed: an indicator nobody sees must not cost a reply. */
  sendTyping = async (chatId: string): Promise<void> => {
    const route = this.chatRoutes.get(chatId)
    if (route?.type !== 'c2c') return
    // No inbound id to ride = no passive window to notify inside (hermes
    // returns on the same check, adapter.py:3086).
    if (!this.passive.get(route.id)) return
    const now = Date.now()
    if (now - (this.typingSentAt.get(chatId) ?? 0) < TYPING_DEBOUNCE_MS) return
    const sent = await this.sendRouted(route, {
      msg_type: MSG_TYPE_INPUT_NOTIFY,
      input_notify: { input_type: 1, input_second: TYPING_INPUT_SECONDS },
    })
    // Recorded on success only, the way hermes stamps `_typing_sent_at`
    // inside its try (adapter.py:3109).
    if (sent.success) this.typingSentAt.set(chatId, now)
  }

  private notAChatId(chatId: string): string {
    return `chat id "${chatId}" is not a QQ chat id (group/user openid or channel id) — check the instance home channel`
  }

  /** One chunk's body (adapter.py:2740 `_build_text_body`): QQ's markdown type
   *  when the platform renders markdown, plain text otherwise. Guild channels
   *  have no markdown variant. */
  private textBody(content: string): Record<string, unknown> {
    return this.markdownSupport
      ? { markdown: { content }, msg_type: MSG_TYPE_MARKDOWN }
      : { content, msg_type: MSG_TYPE_TEXT }
  }

  /** Native media family (adapter.py:1519-1545): every kind uploads through
   *  the same `POST .../files` + msg_type=7 send, differing only in file_type. */
  sendImage = async (chatId: string, image: Buffer | string, caption?: string, metadata?: SendMetadata) =>
    this.sendMedia(chatId, image, MEDIA_TYPE_IMAGE, caption, metadata)

  sendVoice = async (chatId: string, audio: Buffer | string, caption?: string, metadata?: SendMetadata) =>
    this.sendMedia(chatId, audio, MEDIA_TYPE_VOICE, caption, metadata)

  sendVideo = async (chatId: string, video: Buffer | string, caption?: string, metadata?: SendMetadata) =>
    this.sendMedia(chatId, video, MEDIA_TYPE_VIDEO, caption, metadata)

  sendDocument = async (chatId: string, file: Buffer | string, caption?: string, metadata?: SendMetadata) =>
    this.sendMedia(chatId, file, MEDIA_TYPE_FILE, caption, metadata)

  /** Upload media and send it as a native message (adapter.py:1547 `_send_media`).
   *  An http(s) source posts `url=` in one call (QQ fetches and re-hosts it); a
   *  local path or raw bytes take the chunked upload (prepare / PUT parts /
   *  complete) — QQ v2 has no direct byte upload. The returned file_info rides
   *  a msg_type=7 body through the passive-reply send. */
  private async sendMedia(
    chatId: string,
    source: Buffer | string,
    fileType: number,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> {
    if (!(await this.ensureToken()) || !this.accessToken) return { success: false, error: 'no token' }
    const route = this.routeFor(chatId)
    if (route === null) return { success: false, error: this.notAChatId(chatId) }
    if (route.type === 'guild') {
      return { success: false, error: 'guild channel media upload is not supported by this adapter' }
    }
    const ref = typeof metadata?.source === 'string' && metadata.source ? metadata.source
      : typeof source === 'string' ? source : ''
    const fileName = typeof metadata?.fileName === 'string' && metadata.fileName ? metadata.fileName : undefined
    try {
      const upload = /^https?:\/\//i.test(ref)
        ? await this.uploadByUrl(route, fileType, ref, fileName)
        : await this.uploadChunked(route, fileType, fileName, await this.loadLocalBytes(source))
      const wrapped = upload as { file_info?: string; data?: { file_info?: string } }
      const fileInfo = wrapped.file_info ?? wrapped.data?.file_info
      if (!fileInfo) return { success: false, error: `upload returned no file_info: ${JSON.stringify(upload).slice(0, 200)}` }
      const body: Record<string, unknown> = { msg_type: MSG_TYPE_MEDIA, media: { file_info: fileInfo } }
      if (caption) body.content = caption.slice(0, MAX_CONTENT_LENGTH)
      return await this.sendRouted(route, body)
    } catch (e) {
      log.warn({ err: errorMessage(e), fileType }, 'media send failed')
      return { success: false, error: errorMessage(e) }
    }
  }

  /** URL upload (`/v2/.../files` with `url=`; adapter.py:1309 `_upload_media`):
   *  QQ downloads and re-hosts the source, `srv_send_msg: false` keeps the
   *  upload separate from a message send. `file_name` rides only a file-type
   *  upload, defaulting to the URL's basename. */
  private async uploadByUrl(
    route: ChatRoute,
    fileType: number,
    url: string,
    fileName?: string,
  ): Promise<Record<string, unknown>> {
    const name = fileName || new URL(url).pathname.split('/').pop() || 'media'
    return await this.postUpload(this.v2Path(route, 'files'), {
      file_type: fileType,
      url,
      srv_send_msg: false,
      ...(fileType === MEDIA_TYPE_FILE ? { file_name: name } : {}),
    })
  }

  /** Chunked upload (chunked_upload.py `ChunkedUploader.upload`): hash →
   *  upload_prepare → PUT each part to its pre-signed COS URL →
   *  upload_part_finish → `POST .../files {upload_id}` completes into the
   *  same file_info shape the URL upload returns. */
  private async uploadChunked(
    route: ChatRoute,
    fileType: number,
    fileName: string | undefined,
    bytes: Buffer,
  ): Promise<Record<string, unknown>> {
    const name = fileName ?? 'media'
    const prep = await this.uploadPrepare(route, fileType, name, bytes)
    let next = 0
    const workers = Array.from(
      { length: Math.max(1, Math.min(prep.concurrency, MAX_PART_CONCURRENCY)) },
      async () => {
        while (next < prep.parts.length) await this.uploadPart(route, prep, bytes, prep.parts[next++])
      },
    )
    await Promise.all(workers)
    // Completion follows the rich-media merge body (file_type/file_name/
    // upload_id/srv_send_msg=false): without srv_send_msg=false QQ sends the
    // media itself, then the explicit msg_type=7 send collides on (msg_id,
    // msg_seq) with 40054005.
    return await this.withRetries(
      COMPLETE_UPLOAD_RETRIES, COMPLETE_UPLOAD_DELAY_MS, 'complete_upload',
      () => this.postUpload(this.v2Path(route, 'files'), {
        file_type: fileType,
        file_name: name,
        srv_send_msg: false,
        upload_id: prep.uploadId,
      }),
    )
  }

  /** upload_prepare (chunked_upload.py:166-175): md5/sha1/md5_10m + size; the
   *  daily-quota biz_code becomes an actionable non-retryable error. */
  private async uploadPrepare(
    route: ChatRoute,
    fileType: number,
    fileName: string,
    bytes: Buffer,
  ): Promise<PrepareResult> {
    let raw: Record<string, unknown>
    try {
      raw = await this.postUpload(this.v2Path(route, 'upload_prepare'), {
        file_type: fileType,
        file_name: fileName,
        file_size: bytes.length,
        ...fileHashes(bytes),
      })
    } catch (e) {
      if (errorMessage(e).includes(BIZ_DAILY_LIMIT)) {
        throw new Error(`QQ daily upload limit exceeded for ${JSON.stringify(fileName)} (${humanSize(bytes.length)}). Retry tomorrow.`)
      }
      throw e
    }
    const src = (raw.data != null && typeof raw.data === 'object' ? raw.data : raw) as Record<string, unknown>
    const uploadId = str(src.upload_id)
    const rawParts = (Array.isArray(src.parts)
      ? src.parts
      : Array.isArray(src.part_list) ? src.part_list : []) as Array<Record<string, unknown>>
    const parts = rawParts.map(p => ({
      index: Number(p.part_index ?? p.index ?? 0),
      url: str(p.presigned_url ?? p.url),
      blockSize: Number(p.block_size ?? 0),
    }))
    if (!uploadId || !parts.length) {
      throw new Error(`upload_prepare response malformed: ${JSON.stringify(raw).slice(0, 200)}`)
    }
    return {
      uploadId,
      blockSize: Number(src.block_size ?? 0),
      parts,
      concurrency: Number(src.concurrency) || 1,
      retryTimeoutMs: Math.min(
        Number(src.retry_timeout) > 0 ? Number(src.retry_timeout) : PART_FINISH_DEFAULT_TIMEOUT_MS,
        PART_FINISH_MAX_TIMEOUT_MS),
    }
  }

  /** One part: slice its bytes, PUT to the pre-signed COS URL, then
   *  upload_part_finish (chunked_upload.py:177-188 `_upload_one_part`). */
  private async uploadPart(
    route: ChatRoute,
    prep: PrepareResult,
    bytes: Buffer,
    part: UploadPart,
  ): Promise<void> {
    const offset = (part.index - 1) * prep.blockSize
    const length = Math.min(part.blockSize > 0 ? part.blockSize : prep.blockSize, bytes.length - offset)
    const chunk = bytes.subarray(offset, offset + length)
    if (offset < 0 || offset >= bytes.length || chunk.length !== length) {
      throw new Error(`part ${part.index} range ${offset}+${length} outside ${bytes.length}-byte payload`)
    }
    const md5 = createHash('md5').update(chunk).digest('hex')
    await this.withRetries(PART_PUT_RETRIES, 1_000, `PUT part ${part.index}/${prep.parts.length}`, async () => {
      const res = await fetch(part.url, {
        method: 'PUT',
        body: chunk,
        signal: AbortSignal.timeout(PART_PUT_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`COS PUT returned ${res.status}: ${(await res.text()).slice(0, 200)}`)
    })
    const body = { upload_id: prep.uploadId, part_index: part.index, block_size: chunk.length, md5 }
    const deadline = Date.now() + prep.retryTimeoutMs
    for (;;) {
      try {
        await this.postUpload(this.v2Path(route, 'upload_part_finish'), body)
        return
      } catch (e) {
        if (!errorMessage(e).includes(BIZ_PART_RETRYABLE)) throw e
        if (Date.now() >= deadline) {
          throw new Error(`upload_part_finish retry timed out after ${prep.retryTimeoutMs}ms: ${errorMessage(e)}`)
        }
        await this.sleep(PART_FINISH_INTERVAL_MS)
      }
    }
  }

  /** Local path or bytes → raw payload (adapter.py:1595 `_upload_local_file`):
   *  `~` expands, a `<placeholder>`-shaped source is rejected before the read,
   *  a missing file surfaces as its own error. */
  private async loadLocalBytes(source: Buffer | string): Promise<Buffer> {
    if (Buffer.isBuffer(source)) return source
    if (source.startsWith('<') || source.length < 3) {
      throw new Error(`Invalid media source (looks like a placeholder): ${source}`)
    }
    return await readFile(source.replace(/^~(?=\/|$)/, process.env.USERPROFILE ?? process.env.HOME ?? ''))
  }

  /** QQ's media CDN with a fresh bot token; an invalid-token answer clears
   *  the cache and retries once — the same rule as REST sends. */
  private async fetchMedia(url: string): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      if (!(await this.ensureToken()) || !this.accessToken) throw new Error('no token')
      const res = await fetch(url, { headers: { Authorization: `QQBot ${this.accessToken}` } })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        if (attempt === 0 && invalidToken(res.status, body)) {
          this.accessToken = null
          this.tokenExpiresAt = 0
          continue
        }
        throw new Error(`media ${res.status}: ${body.slice(0, 120)}`)
      }
      return res
    }
  }

  /** Authenticated JSON POST for the upload endpoints (adapter.py:1290
   *  `_api_request`): a non-2xx throws with the body inline — the biz_code
   *  matching above reads it from the message. */
  private async postUpload(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt++) {
      if (!(await this.ensureToken()) || !this.accessToken) throw new Error('no token')
      const res = await fetch(`${REST_BASE}${path}`, {
        method: 'POST',
        headers: { Authorization: `QQBot ${this.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(FILE_UPLOAD_TIMEOUT_MS),
      })
      const text = await res.text()
      if (!res.ok) {
        if (attempt === 0 && invalidToken(res.status, text)) {
          this.accessToken = null
          this.tokenExpiresAt = 0
          continue
        }
        throw new Error(`QQ ${res.status}: ${text.slice(0, 200)}`)
      }
      return JSON.parse(text) as Record<string, unknown>
    }
  }

  /** Hermes `_with_retries` (chunked_upload.py:193-207): `retries` extra
   *  attempts, exponential backoff off `delayMs`. */
  private async withRetries<T>(
    retries: number,
    delayMs: number,
    label: string,
    attempt: () => Promise<T>,
  ): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await attempt()
      } catch (e) {
        if (i >= retries) throw new Error(`${label} failed after ${retries + 1} attempts: ${errorMessage(e)}`)
        await this.sleep(delayMs * 2 ** i)
      }
    }
  }

  /** `/v2/{users|groups}/{id}/{endpoint}` for a c2c user or a group
   *  (adapter.py:1399 `_rest_path`). */
  private v2Path(route: ChatRoute, endpoint: string): string {
    return `${route.type === 'c2c' ? '/v2/users' : '/v2/groups'}/${route.id}/${endpoint}`
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  /** POST to the route's v2 messages endpoint, preferring the passive reply
   *  (msg_id + per-reply msg_seq) and degrading to an active message when the
   *  passive window has lapsed. */
  private async sendRouted(route: ChatRoute, body: Record<string, unknown>): Promise<SendResult> {
    const path = this.v2Path(route, 'messages')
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
    for (let attempt = 0; ; attempt++) {
      if (!(await this.ensureToken()) || !this.accessToken) return { success: false, error: 'no token' }
      try {
        const res = await fetch(`${REST_BASE}${path}`, {
          method: 'POST',
          headers: { Authorization: `QQBot ${this.accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (!res.ok) {
          const err = await res.text()
          if (attempt === 0 && invalidToken(res.status, err)) {
            this.accessToken = null
            this.tokenExpiresAt = 0
            continue
          }
          return { success: false, error: `QQ ${res.status}: ${err.slice(0, 200)}` }
        }
        const json = (await res.json()) as { id?: string }
        return { success: true, messageId: json.id }
      } catch (e) {
        return { success: false, error: errorMessage(e) }
      }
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
