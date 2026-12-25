import { createDecipheriv, createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { errorMessage } from '@lucky/util-core/errors.js'
/** WeCom (企业微信) AI Bot platform adapter - Hermes
 *  `plugins/platforms/wecom/adapter.py` + `media.py` core-behavior port. The
 *  WeCom AI Bot uses a **bidirectional WebSocket** to
 *  `wss://openws.work.weixin.qq.com`: subscribe on connect, receive
 *  `aibot_msg_callback` events, send `aibot_send_msg` commands - all as
 *  `{cmd, headers:{req_id}, body}` JSON frames over the same socket. Send
 *  responses are correlated by req_id (adapter.py `_send_request` parity).
 *
 *  Media rides the same socket (media.py): inbound image/file refs are inline
 *  base64 or an AES-256-CBC-encrypted CDN URL; outbound media uploads through
 *  the three-phase `aibot_upload_media_*` handshake and sends the returned
 *  media_id as an image/video/voice/file message, caption following as
 *  markdown.
 *
 *  Config: extra.bot_id (or WECOM_BOT_ID env) + extra.secret (or WECOM_SECRET).
 *
 *  Advanced Hermes features (AES callback crypto, the per-chat send queue,
 *  stream keep-alive, SSRF redirect guards) are follow-ups. */
import WebSocket from 'ws'
import type { BasePlatformAdapter, SendMetadata } from '@lucky/gateway/base-adapter.js'
import type { PlatformConfig, SendResult, InboundMessage, InboundAttachment, SessionSource } from '@lucky/gateway/types.js'
import { chunkMarkdown } from '@lucky/gateway/markdown.js'
import { MAX_MEDIA_BYTES } from '@lucky/gateway/media.js'
import { dispatchInbound } from '@lucky/gateway/index.js'
import logger from '@lucky/gateway/logger.js'

const log = logger('gateway:wecom')
const DEFAULT_WS_URL = 'wss://openws.work.weixin.qq.com'
const HEARTBEAT_INTERVAL_MS = 30_000
const MAX_MESSAGE_LENGTH = 4000
const REQUEST_TIMEOUT_MS = 15_000
/** media.py:26-33 — WeCom's per-type upload caps: past the absolute cap the
 *  send is rejected, per-type oversize and non-AMR voice downgrade to a file. */
const IMAGE_MAX_BYTES = 10 * 1024 * 1024
const VIDEO_MAX_BYTES = 10 * 1024 * 1024
const VOICE_MAX_BYTES = 2 * 1024 * 1024
const ABSOLUTE_MAX_BYTES = 20 * 1024 * 1024
const UPLOAD_CHUNK_SIZE = 512 * 1024
const MAX_UPLOAD_CHUNKS = 100
/** Inbound pulls cap at the gateway's shared media budget, not WeCom's 20MB. */
const MAX_INBOUND_BYTES = MAX_MEDIA_BYTES

/** One outbound media type — the `type` the upload handshake and msgtype take. */
type WecomMediaType = 'image' | 'video' | 'voice' | 'file'

/** media.py:38 _TYPE_LIMITS — type -> [max bytes, label, human cap]. */
const TYPE_LIMITS: Partial<Record<WecomMediaType, readonly [number, string, string]>> = {
  image: [IMAGE_MAX_BYTES, '图片', '10MB'],
  video: [VIDEO_MAX_BYTES, '视频', '10MB'],
  voice: [VOICE_MAX_BYTES, '语音', '2MB'],
}

/** node has no mimetypes module — the extensions a media send needs. */
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/x-wav',
  '.amr': 'audio/amr',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
const EXT_BY_MIME: Record<string, string> = Object.fromEntries(
  Object.entries(MIME_BY_EXT).map(([ext, mime]) => [mime, ext]),
)

function guessMime(name: string): string {
  return MIME_BY_EXT[extname(name).toLowerCase()] ?? 'application/octet-stream'
}

/** media.py:207 _normalize_content_type — a missing or generic CDN label falls
 *  back to the name's extension. */
function normalizeContentType(contentType: string, name: string): string {
  const normalized = contentType.split(';', 1)[0].trim().toLowerCase()
  return normalized && normalized !== 'application/octet-stream' && normalized !== 'text/plain'
    ? normalized
    : guessMime(name)
}

/** media.py:212 _detect_wecom_media_type — application/ogg is a voice; other
 *  mimes route by prefix, everything else ships as a file. */
function detectMediaType(contentType: string): WecomMediaType {
  if (contentType === 'application/ogg') return 'voice'
  if (contentType.startsWith('image/')) return 'image'
  if (contentType.startsWith('video/')) return 'video'
  if (contentType.startsWith('audio/')) return 'voice'
  return 'file'
}

/** media.py:49 _media_body — one msgtype payload naming the uploaded media_id. */
function mediaBody(mediaType: WecomMediaType, mediaId: string): Record<string, unknown> {
  return { msgtype: mediaType, [mediaType]: { media_id: mediaId } }
}

/** media.py:217 _apply_file_size_limits — the verdict for one prepared media
 *  payload: reject past the absolute cap, otherwise downgrade to a file when
 *  the type's own cap is exceeded or the voice codec is one WeCom cannot play. */
function sizeVerdict(size: number, detected: WecomMediaType, contentType: string): {
  finalType: WecomMediaType
  reject?: string
  downgrade?: string
} {
  const mb = (size / (1024 * 1024)).toFixed(2)
  if (size > ABSOLUTE_MAX_BYTES) {
    return {
      finalType: detected,
      reject: `文件大小 ${mb}MB 超过了企业微信允许的最大限制 20MB，无法发送。请尝试压缩文件或减小文件大小。`,
    }
  }
  if (detected === 'voice' && contentType && contentType !== 'audio/amr') {
    return { finalType: 'file', downgrade: `语音格式 ${contentType} 不支持，企微仅支持 AMR 格式，已转为文件格式发送` }
  }
  const limit = TYPE_LIMITS[detected]
  if (limit && size > limit[0]) {
    return { finalType: 'file', downgrade: `${limit[1]}大小 ${mb}MB 超过 ${limit[2]} 限制，已转为文件格式发送` }
  }
  return { finalType: detected }
}

/** hermes _dict_at: the dict value at `key`, else an empty object. */
function objectAt(container: unknown, key: string): Record<string, unknown> {
  const value = (container as Record<string, unknown> | undefined)?.[key]
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

/** Read one string field off a decoded frame body ('' for anything else). */
function stringAt(container: unknown, key: string): string {
  const value = (container as Record<string, unknown> | undefined)?.[key]
  return typeof value === 'string' ? value : ''
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** The inbound body of a message callback. Fields are optional because the
 *  same interface covers a text callback and a media one. */
interface WecomBody {
  chatid?: string
  chat_id?: string
  /** WeCom nests content (`text: {content}`); some payloads carry flat strings. */
  text?: unknown
  content?: unknown
  /** Present on media callbacks, whose text fields are absent. */
  message?: unknown
  user_id?: string
  user_name?: string
  req_id?: string
  msgtype?: string
  image?: WecomMediaRef
  file?: WecomMediaRef
  /** AI Bot attachments ride appmsg with a title (PDF/Word/Excel). */
  appmsg?: { title?: string; file?: WecomMediaRef; image?: WecomMediaRef }
  /** A voice callback's transcript. */
  voice?: { content?: string }
  mixed?: { msg_item?: Array<{ msgtype?: string; text?: unknown; image?: WecomMediaRef }> }
  quote?: { msgtype?: string; image?: WecomMediaRef; file?: WecomMediaRef }
}

/** One inbound media reference (media.py `_cache_media`): inline base64 or an
 *  AES-keyed CDN URL. */
interface WecomMediaRef {
  base64?: string
  url?: string
  /** AES key for the CDN payload, URL-encoded base64 in some payloads. */
  aeskey?: string
  filename?: string
  name?: string
}

/** One WeCom AI Bot frame: a response correlated to a request, or a pushed
 *  callback. A frame is one or the other, never both. */
interface WecomFrame {
  cmd?: string
  type?: string
  headers?: { req_id?: string }
  req_id?: string
  body?: WecomBody
  code?: number
  ok?: boolean
  /** Vendor error fields of a rejected command. */
  errcode?: number
  errmsg?: string
  /** Failure text of a rejected command — the vendor carries it under either name. */
  msg?: string
  message?: string
}

/** One pending WebSocket request awaiting a correlated response. */
interface PendingRequest {
  resolve: (resp: WecomFrame) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class WeComAdapter implements BasePlatformAdapter {
  readonly kind = 'wecom'
  readonly displayName = '企业微信 (WeCom)'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private botId!: string
  private secret!: string
  private wsUrl!: string
  private ws: WebSocket | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private reqCounter = 0
  private pending = new Map<string, PendingRequest>()
  /** Latest inbound req_id per chat — a media send answers passively with it
   *  (media.py `_cached_reply_req_id`; groups only ever receive passive sends). */
  private lastReqIds = new Map<string, string>()
  /** Set while an intentional disconnect runs, or once a death is reported:
   *  neither is a second transport death. */
  private stopped = false
  /** Whether the last heartbeat is still unanswered — a socket that died
   *  without a close event answers nothing. */
  private awaitingPong = false

  constructor(instanceId: string) {
    this.platform = instanceId
  }
  private connected = false

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    this.botId = (opts.config.extra.bot_id as string) || process.env.WECOM_BOT_ID || ''
    this.secret = (opts.config.extra.secret as string) || process.env.WECOM_SECRET || ''
    this.wsUrl = (opts.config.extra.websocket_url as string) || DEFAULT_WS_URL
    if (!this.botId || !this.secret) {
      log.error('bot_id/secret not configured')
      return false
    }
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
        this.ws = new WebSocket(this.wsUrl)
        this.ws.on('open', () => {
          void this.onOpen(done)
        })
        this.ws.on('message', (data: WebSocket.RawData) => {
          try {
            const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
            this.onMessage(JSON.parse(buf.toString('utf8')) as WecomFrame)
          } catch (e) {
            log.warn({ err: errorMessage(e) }, 'ws message parse failed')
          }
        })
        this.ws.on('close', (code: number) => {
          log.info({ code }, 'ws closed')
          this.cleanup()
          this.reportLost(`ws closed (${code})`)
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

  /** On WS open: send aibot_subscribe, start heartbeat (adapter.py connect parity). */
  private async onOpen(done: (ok: boolean) => void): Promise<void> {
    try {
      const resp = await this.sendRequest('aibot_subscribe', { bot_id: this.botId, secret: this.secret })
      if (resp.code === 0 || resp.ok) {
        log.info('subscribed to WeCom AI Bot')
        this.connected = true
        this.startHeartbeat()
        done(true)
      } else {
        log.error({ resp }, 'subscribe failed')
        done(false)
      }
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'subscribe error')
      done(false)
    }
  }

  /** Protocol-level liveness: the WebSocket layer answers a ping with a pong,
   *  so an unanswered one is a socket that died without a close event. */
  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      const ws = this.ws
      if (this.awaitingPong) {
        this.reportLost('heartbeat unanswered')
        return
      }
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      this.awaitingPong = true
      ws.ping(() => {
        this.awaitingPong = false
      })
    }, HEARTBEAT_INTERVAL_MS)
    this.heartbeatTimer.unref()
  }

  /** Surface a transport death to the gateway, once per connection; a no-op
   *  once the connection is being torn down on purpose. */
  private reportLost(reason: string): void {
    if (this.stopped) return
    this.stopped = true
    this.onTransportLost?.(reason)
  }

  /** Process one WS message: route by cmd (adapter.py _listen_loop parity). */
  private onMessage(msg: WecomFrame): void {
    const cmd = msg.cmd ?? msg.type
    const reqId = msg.headers?.req_id ?? msg.req_id
    // Correlated response to a pending send_request.
    if (reqId && this.pending.has(reqId)) {
      const p = this.pending.get(reqId)
      if (p === undefined) return
      this.pending.delete(reqId)
      clearTimeout(p.timer)
      p.resolve(msg)
      return
    }
    // Inbound message callback.
    if (cmd === 'aibot_msg_callback' || cmd === 'aibot_callback') {
      void this.handleInbound(msg.body ?? msg)
    }
  }

  /** adapter.py:500 _extract_text — a mixed message's text items; else the
   *  text content, a voice message's transcript, an appmsg attachment's title.
   *  Empty parts drop out. */
  private static extractText(body: WecomBody): string {
    const msgtype = (body.msgtype ?? '').toLowerCase()
    const textOf = (value: unknown): string => {
      const content = value && typeof value === 'object' ? (value as { content?: unknown }).content : value
      return typeof content === 'string' ? content.trim() : ''
    }
    const mixedText = (body.mixed?.msg_item ?? [])
      .filter(item => (item.msgtype ?? '').toLowerCase() === 'text')
      .map(item => textOf(item.text))
    const parts = msgtype === 'mixed'
      ? mixedText
      : [
        textOf(body.text) || textOf(body.content) || textOf(body.message),
        msgtype === 'voice' ? textOf(body.voice) : '',
        msgtype === 'appmsg' ? (body.appmsg?.title ?? '').trim() : '',
      ]
    return parts.filter(Boolean).join('\n').trim()
  }

  /** media.py:56 _extract_media — the body's media refs, quote included: a
   *  mixed message's image items, the top-level image/file, an appmsg
   *  attachment, and a quoted image/file. */
  private mediaRefs(body: WecomBody): Array<{ kind: 'image' | 'file'; ref: WecomMediaRef }> {
    const refs: Array<{ kind: 'image' | 'file'; ref: WecomMediaRef }> = []
    const add = (kind: 'image' | 'file', ref: WecomMediaRef | undefined): void => {
      if (ref && typeof ref === 'object') refs.push({ kind, ref })
    }
    const msgtype = (body.msgtype ?? '').toLowerCase()
    if (msgtype === 'mixed') {
      for (const item of body.mixed?.msg_item ?? []) {
        if ((item.msgtype ?? '').toLowerCase() === 'image') add('image', item.image)
      }
    } else {
      add('image', body.image)
      if (msgtype === 'file') add('file', body.file)
      if (msgtype === 'appmsg') {
        add('file', body.appmsg?.file)
        add('image', body.appmsg?.image)
      }
    }
    const quote = body.quote
    const quoteType = (quote?.msgtype ?? '').toLowerCase()
    if (quoteType === 'image' || quoteType === 'file') add(quoteType, quote?.[quoteType])
    return refs
  }

  /** media.py:84 _cache_media — inline base64 or a CDN URL pulled in-band
   *  (decrypted under the ref's AES key) into attachment bytes; a ref that
   *  cannot be fetched keeps its URL as the prompt placeholder. */
  private async toAttachments(body: WecomBody): Promise<InboundAttachment[]> {
    const out: InboundAttachment[] = []
    for (const { kind, ref } of this.mediaRefs(body)) {
      const name =
        (typeof ref.filename === 'string' && ref.filename.trim()) ||
        (typeof ref.name === 'string' && ref.name.trim()) ||
        'wecom_file'
      const att: InboundAttachment = {
        kind,
        name,
        ...(ref.url ? { url: ref.url } : {}),
      }
      try {
        let data: Buffer
        let contentType = ''
        if (ref.base64) {
          data = Buffer.from(ref.base64.split(',').pop() ?? '', 'base64')
        } else if (ref.url) {
          const res = await fetch(ref.url, { headers: { 'User-Agent': 'lucky-gateway', Accept: '*/*' } })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          if (Number(res.headers.get('content-length') ?? 0) > MAX_INBOUND_BYTES) {
            throw new Error('remote media exceeds limit')
          }
          data = Buffer.from(await res.arrayBuffer())
          if (!data.length || data.length > MAX_INBOUND_BYTES) throw new Error('remote media exceeds limit')
          // The key arrives URL-encoded in some payloads (%2F, %3D).
          const aesKey = safeDecode((ref.aeskey ?? '').trim())
          if (aesKey) data = this.decryptFileBytes(data, aesKey)
          contentType = (res.headers.get('content-type') ?? '').split(';', 1)[0].trim()
        } else {
          continue // neither bytes nor a fetchable URL — hermes drops the ref
        }
        const mediaType =
          kind === 'image'
            ? contentType.startsWith('image/')
              ? contentType
              : guessMime(name)
            : contentType || guessMime(name)
        out.push({
          ...att,
          ...(mediaType && mediaType !== 'application/octet-stream' ? { mediaType } : {}),
          ...(data.length && data.length <= MAX_INBOUND_BYTES ? { data: data.toString('base64') } : {}),
        })
      } catch (e) {
        log.debug({ err: errorMessage(e), kind }, 'inbound media pull failed — placeholder stays')
        out.push(att)
      }
    }
    return out
  }

  /** media.py:154 _decrypt_file_bytes — WeCom CDN payloads are AES-256-CBC
   *  under the (unpadded-base64) media key, IV = the key's first half. */
  private decryptFileBytes(encrypted: Buffer, aesKey: string): Buffer {
    if (!encrypted.length) throw new Error('encrypted_data is empty')
    if (!aesKey) throw new Error('aes_key is required')
    const key = Buffer.from(aesKey + '='.repeat((4 - (aesKey.length % 4)) % 4), 'base64')
    if (key.length !== 32) throw new Error(`Invalid WeCom AES key length: expected 32 bytes, got ${key.length}`)
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false)
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()])
    const pad = decrypted[decrypted.length - 1]
    if (pad < 1 || pad > 32 || pad > decrypted.length) throw new Error(`Invalid PKCS#7 padding value: ${pad}`)
    if (!decrypted.subarray(decrypted.length - pad).every(byte => byte === pad)) {
      throw new Error('Invalid PKCS#7 padding: padding bytes mismatch')
    }
    return decrypted.subarray(0, decrypted.length - pad)
  }

  /** aibot_msg_callback -> InboundMessage -> agent -> reply (adapter.py:419).
   *  Media refs become attachments, so a media-only callback dispatches with
   *  the bytes as the turn's content blocks. */
  private async handleInbound(body: WecomBody): Promise<void> {
    const chatId = body.chatid ?? body.chat_id
    if (!chatId) return
    if (body.req_id) {
      // Passive-reply req_id for this chat; media sends answer with it.
      this.lastReqIds.set(chatId, body.req_id)
      if (this.lastReqIds.size > 1000) this.lastReqIds.delete(this.lastReqIds.keys().next().value as string)
    }
    const text = WeComAdapter.extractText(body)
    const attachments = await this.toAttachments(body)
    if (!text.trim() && !attachments.length) return
    const source: SessionSource = {
      platform: this.platform,
      chatId,
      userId: body.user_id,
      name: body.user_name ?? chatId,
    }
    const inbound: InboundMessage = {
      source,
      text,
      replyToMessageId: body.req_id,
      ...(attachments.length ? { attachments } : {}),
    }
    try {
      const reply = await dispatchInbound(inbound)
      if (reply) await this.send(chatId, reply, body.req_id)
    } catch (e) {
      log.error({ err: errorMessage(e), chatId }, 'inbound handling failed')
    }
  }

  /** Send aibot_send_msg via the WS (adapter.py send parity). Reply
   *  correlation: if replyTo is a req_id, use aibot_respond_msg instead. A
   *  reply longer than the message cap is split — WeCom correlates a reply to
   *  the request it answers, so only the first chunk carries the req_id and
   *  the rest go out as proactive messages. */
  send = async (chatId: string, content: string, replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim() || this.ws?.readyState !== WebSocket.OPEN) {
      return { success: !content.trim(), error: this.ws?.readyState !== WebSocket.OPEN ? 'not connected' : undefined }
    }
    const chunks = chunkMarkdown(content, MAX_MESSAGE_LENGTH)
    let last: SendResult = { success: false, error: 'empty reply' }
    for (let i = 0; i < chunks.length; i++) {
      last = await this.sendOne(chatId, chunks[i], i === 0 ? replyTo : undefined)
      if (!last.success) break
    }
    return last
  }

  /** One aibot frame: a correlated reply when answering an inbound request,
   *  a proactive send otherwise. */
  private async sendOne(chatId: string, content: string, replyTo?: string): Promise<SendResult> {
    try {
      const body: Record<string, unknown> = {
        chatid: chatId,
        msgtype: 'markdown',
        markdown: { content },
      }
      if (replyTo) body.req_id = replyTo
      const resp = await this.sendRequest(replyTo ? 'aibot_respond_msg' : 'aibot_send_msg', body)
      if (resp.code === 0 || resp.ok) return { success: true, messageId: resp.headers?.req_id }
      return { success: false, error: `WeCom ${resp.code}: ${resp.msg ?? resp.message}` }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** adapter.py:570 _response_error — WeCom replies carry errcode/errmsg
   *  (0/absent = ok). */
  private static responseError(resp: WecomFrame): string | null {
    const errcode = resp.errcode ?? resp.code
    return errcode == null || errcode === 0
      ? null
      : `WeCom errcode ${errcode}: ${resp.errmsg ?? resp.msg ?? resp.message ?? 'unknown error'}`
  }

  /** One checked command round-trip (media.py:257 _checked_request). */
  private async checkedRequest(cmd: string, body: Record<string, unknown>, operation: string): Promise<WecomFrame> {
    const resp = await this.sendRequest(cmd, body)
    const error = WeComAdapter.responseError(resp)
    if (error) throw new Error(`${operation} failed: ${error}`)
    return resp
  }

  /** media.py:261 _upload_media_bytes — the three-phase chunked upload; base64
   *  chunks ride the same socket, 0-based chunk indexes like the official SDK. */
  private async uploadMedia(data: Buffer, mediaType: WecomMediaType, filename: string): Promise<string> {
    if (!data.length) throw new Error('Cannot upload empty media')
    const totalChunks = Math.ceil(data.length / UPLOAD_CHUNK_SIZE)
    if (totalChunks > MAX_UPLOAD_CHUNKS) {
      throw new Error(`File too large: ${totalChunks} chunks exceeds maximum of ${MAX_UPLOAD_CHUNKS} chunks`)
    }
    const init = await this.checkedRequest(
      'aibot_upload_media_init',
      {
        type: mediaType,
        filename,
        total_size: data.length,
        total_chunks: totalChunks,
        md5: createHash('md5').update(data).digest('hex'),
      },
      'media upload init',
    )
    const uploadId = stringAt(objectAt(init.body, 'body'), 'upload_id').trim()
    if (!uploadId) throw new Error('media upload init failed: missing upload_id in response')
    for (let index = 0; index < totalChunks; index++) {
      await this.checkedRequest(
        'aibot_upload_media_chunk',
        {
          upload_id: uploadId,
          chunk_index: index,
          base64_data: data.subarray(index * UPLOAD_CHUNK_SIZE, (index + 1) * UPLOAD_CHUNK_SIZE).toString('base64'),
        },
        `media upload chunk ${index}`,
      )
    }
    const finish = await this.checkedRequest('aibot_upload_media_finish', { upload_id: uploadId }, 'media upload finish')
    const mediaId = stringAt(objectAt(finish.body, 'body'), 'media_id').trim()
    if (!mediaId) throw new Error('media upload finish failed: missing media_id in response')
    return mediaId
  }

  /** media.py:234 _load_outbound_media — one outbound source to bytes: raw
   *  bytes, an http(s) URL (capped), or a local/file path. */
  private async loadMedia(
    source: Buffer | string,
    fileName?: string,
  ): Promise<{ data: Buffer; contentType: string; name: string }> {
    if (Buffer.isBuffer(source)) {
      if (!source.length) throw new Error('media source is required')
      return { data: source, contentType: normalizeContentType('', fileName ?? ''), name: fileName ?? 'file.bin' }
    }
    const text = source.trim()
    if (!text) throw new Error('media source is required')
    if (/^<[^>\n]+>$/.test(text)) throw new Error(`Media placeholder was not replaced with a real file path: ${text}`)
    if (/^https?:\/\//i.test(text)) {
      const res = await fetch(text)
      if (!res.ok) throw new Error(`media download HTTP ${res.status}`)
      const data = Buffer.from(await res.arrayBuffer())
      if (!data.length || data.length > ABSOLUTE_MAX_BYTES) {
        throw new Error(`Remote media exceeds WeCom limit: ${data.length} bytes > ${ABSOLUTE_MAX_BYTES} bytes`)
      }
      const disposition = res.headers.get('content-disposition') ?? ''
      const named = /filename="?([^";]+)"?/.exec(disposition)?.[1]
      const urlName = safeDecode(new URL(text).pathname.split('/').pop() ?? '')
      let name = fileName ?? named ?? (urlName.includes('.') ? urlName : '')
      if (!name) {
        const ext = EXT_BY_MIME[normalizeContentType(res.headers.get('content-type') ?? '', '')] ?? '.bin'
        name = `document${ext}`
      }
      return { data, contentType: normalizeContentType(res.headers.get('content-type') ?? '', name), name }
    }
    const path = /^file:\/\//i.test(text) ? fileURLToPath(text) : text
    const name = fileName ?? basename(path)
    return { data: await readFile(path), contentType: normalizeContentType('', name), name }
  }

  /** media.py:293 _send_media_source — prepare, upload, then the native media
   *  message; caption and a downgrade notice follow as markdown. A passive
   *  reply carries the chat's last inbound req_id, a proactive send otherwise. */
  private async sendMedia(
    chatId: string,
    source: Buffer | string,
    caption: string | undefined,
    metadata?: SendMetadata,
  ): Promise<SendResult> {
    if (!chatId) return { success: false, error: 'chat_id is required' }
    let prepared: { data: Buffer; contentType: string; name: string }
    try {
      prepared = await this.loadMedia(source, typeof metadata?.fileName === 'string' ? metadata.fileName || undefined : undefined)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
    const verdict = sizeVerdict(prepared.data.length, detectMediaType(prepared.contentType), prepared.contentType)
    if (verdict.reject) {
      const text = [caption, `⚠️ ${verdict.reject}`].filter(Boolean).join('\n')
      if (text) await this.send(chatId, text)
      return { success: false, error: verdict.reject }
    }
    try {
      const mediaId = await this.uploadMedia(prepared.data, verdict.finalType, prepared.name)
      const frame = mediaBody(verdict.finalType, mediaId)
      const replyReqId = this.lastReqIds.get(chatId)
      if (replyReqId) frame.req_id = replyReqId
      else frame.chatid = chatId
      const resp = await this.checkedRequest(
        replyReqId ? 'aibot_respond_msg' : 'aibot_send_msg',
        frame,
        'send media message',
      )
      const messageId = resp.headers?.req_id ?? randomUUID().slice(0, 12)
      for (const text of [caption, verdict.downgrade ? `ℹ️ ${verdict.downgrade}` : ''].filter((t): t is string => Boolean(t))) {
        const followup = await this.send(chatId, text)
        if (!followup.success) log.warn({ err: followup.error }, 'media follow-up markdown failed')
      }
      return { success: true, messageId }
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'media send failed')
      return { success: false, error: errorMessage(e) }
    }
  }

  /** media.py:334 send_image — a URL source that failed as media falls back to
   *  a text send carrying the URL (WeCom renders it inline). */
  sendImage = async (
    chatId: string,
    image: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    const result = await this.sendMedia(chatId, image, caption, metadata)
    if (result.success || typeof image !== 'string' || !/^https?:\/\//i.test(image.trim())) return result
    log.warn({ err: result.error }, 'image media send failed — falling back to a text send')
    return this.send(chatId, caption ? `${caption}\n${image}` : image)
  }

  /** media.py:341-352 — every sender funnels into the same upload+send. */
  sendVoice = async (chatId: string, audio: Buffer | string, caption?: string, metadata?: SendMetadata): Promise<SendResult> =>
    this.sendMedia(chatId, audio, caption, metadata)

  sendVideo = async (chatId: string, video: Buffer | string, caption?: string, metadata?: SendMetadata): Promise<SendResult> =>
    this.sendMedia(chatId, video, caption, metadata)

  sendDocument = async (chatId: string, file: Buffer | string, caption?: string, metadata?: SendMetadata): Promise<SendResult> =>
    this.sendMedia(chatId, file, caption, metadata)

  /** Send a {cmd, headers:{req_id}, body} frame + await the correlated
   *  response (adapter.py:458 _send_request parity). */
  private sendRequest(cmd: string, body: Record<string, unknown>): Promise<WecomFrame> {
    const reqId = `req_${++this.reqCounter}_${Date.now()}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId)
        reject(new Error(`WeCom ${cmd} timeout`))
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(reqId, { resolve, reject, timer })
      try {
        this.ws?.send(JSON.stringify({ cmd, headers: { req_id: reqId }, body }))
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(reqId)
        reject(e instanceof Error ? e : new Error(errorMessage(e)))
      }
    })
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
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error('disconnected'))
    }
    this.pending.clear()
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
    this.ws = null
  }
}
