import { errorMessage } from '@lucky/util-core/errors.js'
/** DingTalk (钉钉) platform adapter - Hermes `plugins/platforms/dingtalk/adapter.py`
 *  core-behavior port. DingTalk uses a **Stream** connection (WebSocket to
 *  DingTalk's gateway) for real-time message reception + per-message
 *  **session_webhook** URLs for replies (each incoming message carries its own
 *  reply endpoint). This replaces the Hermes dingtalk-stream SDK with direct
 *  WebSocket + fetch.
 *
 *  Auth: POST /v1.0/gateway/connections/open {clientId, clientSecret} -> ticket
 *  + endpoint. WS connect to {endpoint}?ticket={ticket}.
 *
 *  Config: extra.client_id (or DINGTALK_CLIENT_ID env) + extra.client_secret
 *  (or DINGTALK_CLIENT_SECRET env).
 *
 *  Media: a session_webhook reply has no native attachment, so a remote image
 *  renders inline as markdown and a local file has no upload path (hermes
 *  adapter.py:424). Inbound media arrives as a download code and is exchanged
 *  for its download URL through the official robot message-file endpoint.
 *
 *  Advanced Hermes features (AI Cards, rich cards, group policy, @mention
 *  filtering, session_webhook expiry tracking) are follow-ups. */
import WebSocket from 'ws'
import type { BasePlatformAdapter, SendMetadata } from '@lucky/gateway/base-adapter.js'
import type { PlatformConfig, SendResult, InboundAttachment, InboundMessage, SessionSource } from '@lucky/gateway/types.js'
import { chunkMarkdown } from '@lucky/gateway/markdown.js'
import { MAX_MEDIA_BYTES } from '@lucky/gateway/media.js'
import { dispatchInbound } from '@lucky/gateway/index.js'
import logger from '@lucky/gateway/logger.js'

const log = logger('gateway:dingtalk')
const OPEN_API = 'https://api.dingtalk.com'
const HEARTBEAT_MS = 30_000
const MAX_MESSAGE_LENGTH = 20000

/** Cached session_webhook per chat (with expiry) for reply routing. */
interface SessionWebhook {
  url: string
  expiresAt: number
}

/** One chatbot callback frame off the Stream socket. Media arrives as a
 *  download code on the type-specific carrier — `imageContent` for a picture,
 *  `content` for a file/voice/video, a `richTextList` item for rich text
 *  (hermes `extract_media`, inbound.py:112). */
interface DingtalkMessage {
  conversationId?: string
  text?: string
  textContent?: string
  msgtype?: string
  sessionWebhook?: string
  sessionWebhookExpiredTime?: number
  senderStaffId?: string
  senderNick?: string
  msgId?: string
  imageContent?: { downloadCode?: string }
  content?: { downloadCode?: string; fileName?: string; recognition?: string }
  richTextContent?: { richTextList?: Array<{ type?: string; text?: string; downloadCode?: string; pictureDownloadCode?: string }> }
}

/** The kind a DingTalk rich-text item's `type` stands for (hermes
 *  DINGTALK_TYPE_MAPPING, inbound.py). */
const RICH_KIND: Record<string, InboundAttachment['kind'] | undefined> = {
  picture: 'image',
  voice: 'voice',
  audio: 'voice',
  video: 'video',
}

function richKind(type: string | undefined): InboundAttachment['kind'] {
  return (type && RICH_KIND[type]) || 'file'
}

export class DingTalkAdapter implements BasePlatformAdapter {
  readonly kind = 'dingtalk'
  readonly displayName = '钉钉 (DingTalk)'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private clientId!: string
  private clientSecret!: string
  private ws: WebSocket | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private webhooks = new Map<string, SessionWebhook>()
  /** OpenAPI access token (media download); refreshed at 2h minus a margin. */
  private token: string | null = null
  private tokenExpiresAt = 0
  private connected = false
  /** Set while an intentional disconnect runs, or once a death is reported:
   *  neither is a second transport death. */
  private stopped = false
  /** Whether the last heartbeat is still unanswered — a socket that died
   *  without a close event answers nothing. */
  private awaitingPong = false

  constructor(instanceId: string) {
    this.platform = instanceId
  }

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    this.clientId = (opts.config.extra.client_id as string) || process.env.DINGTALK_CLIENT_ID || ''
    this.clientSecret = (opts.config.extra.client_secret as string) || process.env.DINGTALK_CLIENT_SECRET || ''
    if (!this.clientId || !this.clientSecret) {
      log.error('client_id/client_secret not configured')
      return false
    }
    // Step 1: get the Stream ticket + endpoint.
    let ticket: string, endpoint: string
    try {
      const res = await fetch(`${OPEN_API}/v1.0/gateway/connections/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: this.clientId, clientSecret: this.clientSecret }),
      })
      const json = (await res.json()) as { ticket?: string; endpoint?: string }
      if (!json.ticket || !json.endpoint) {
        log.error({ json }, 'open gateway failed')
        return false
      }
      ticket = json.ticket
      endpoint = json.endpoint
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'open gateway error')
      return false
    }
    // Step 2: connect the WebSocket.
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
        this.ws = new WebSocket(`${endpoint}?ticket=${encodeURIComponent(ticket)}`)
        this.ws.on('open', () => {
          log.info('stream ws open')
          this.connected = true
          this.startHeartbeat()
          done(true)
        })
        this.ws.on('message', (data: WebSocket.RawData) => {
          const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
          try {
            void this.onMessage(JSON.parse(buf.toString('utf8')) as DingtalkMessage)
          } catch (e) {
            log.warn({ err: errorMessage(e) }, 'ws parse failed')
          }
        })
        this.ws.on('close', (code: number) => {
          log.info({ code }, 'ws closed')
          this.cleanup()
          this.reportLost(`stream ws closed (${code})`)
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

  /** Access token for the OpenAPI calls (POST /v1.0/oauth2/accessToken,
   *  cached for its 2h life — the platform rate-limits re-fetching). */
  private async accessToken(): Promise<string | undefined> {
    if (this.token !== null && Date.now() < this.tokenExpiresAt) return this.token
    try {
      const res = await fetch(`${OPEN_API}/v1.0/oauth2/accessToken`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appKey: this.clientId, appSecret: this.clientSecret }),
      })
      const json = (await res.json()) as { accessToken?: string; expireIn?: number }
      if (!json.accessToken) return undefined
      this.token = json.accessToken
      this.tokenExpiresAt = Date.now() + (json.expireIn ?? 7200) * 1000 - 60_000
      return this.token
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'access token fetch failed')
      return undefined
    }
  }

  /** Exchange one inbound `downloadCode` for its temporary download URL
   *  (POST /v1.0/robot/messageFiles/download — the official endpoint for robot
   *  message files; the returned link needs no further auth). */
  private async resolveDownloadUrl(code: string): Promise<string | undefined> {
    const token = await this.accessToken()
    if (!token) return undefined
    try {
      const res = await fetch(`${OPEN_API}/v1.0/robot/messageFiles/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-acs-dingtalk-access-token': token },
        body: JSON.stringify({ downloadCode: code, robotCode: this.clientId }),
      })
      const json = (await res.json()) as { downloadUrl?: string }
      return json.downloadUrl
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'download url resolve failed')
      return undefined
    }
  }

  /** Every media item the frame carries, as `(downloadCode, kind)` pairs
   *  (hermes `collect_download_codes` + `extract_media`, inbound.py:112-183). */
  private mediaItems(msg: DingtalkMessage): Array<{ code: string; kind: InboundAttachment['kind']; name?: string }> {
    const items: Array<{ code: string; kind: InboundAttachment['kind']; name?: string }> = []
    if (msg.imageContent?.downloadCode) items.push({ code: msg.imageContent.downloadCode, kind: 'image' })
    for (const item of msg.richTextContent?.richTextList ?? []) {
      const code = item.downloadCode ?? item.pictureDownloadCode
      if (code) items.push({ code, kind: richKind(item.type) })
    }
    if (msg.content?.downloadCode) {
      const type = msg.msgtype
      const isImage = /\.(png|jpe?g|gif|webp|bmp)$/i.test(msg.content.fileName ?? '')
      const kind: InboundAttachment['kind'] = type === 'file' || type === 'image'
        ? (isImage ? 'image' : 'file')
        : type === 'video'
          ? 'video'
          : type === 'audio' || type === 'voice'
            ? 'voice'
            : 'file'
      items.push({ code: msg.content.downloadCode, kind, ...(msg.content.fileName ? { name: msg.content.fileName } : {}) })
    }
    return items
  }

  /** Process one Stream message: chatbot callback -> InboundMessage (adapter.py ChatbotHandler).
   *  A voice note's own recognition text rides `content.recognition`, so it
   *  becomes the turn's text and the audio is not re-run through STT
   *  (hermes inbound.py:147). */
  private async onMessage(msg: DingtalkMessage): Promise<void> {
    // DingTalk Stream frames: {conversationId, text, sessionWebhook, sessionWebhookExpiredTime, senderStaffId, msgId, ...}
    const chatId = msg.conversationId
    const text = msg.text ?? msg.textContent ?? ''
    if (!chatId || (!text && !msg.content?.recognition)) return
    // Cache the session_webhook for this chat (with expiry).
    if (msg.sessionWebhook) {
      this.webhooks.set(chatId, {
        url: msg.sessionWebhook,
        expiresAt: msg.sessionWebhookExpiredTime ?? Date.now() + 7200_000,
      })
    }
    const source: SessionSource = {
      platform: this.platform,
      chatId,
      userId: msg.senderStaffId,
      name: msg.senderNick ?? chatId,
    }
    const attachments: InboundAttachment[] = []
    for (const item of this.mediaItems(msg)) {
      const url = await this.resolveDownloadUrl(item.code)
      const attachment: InboundAttachment = {
        kind: item.kind,
        ...(item.name ? { name: item.name } : {}),
        ...(url ? { url } : {}),
      }
      // Raster and voice bytes ride in-band (the attachment seam admits an
      // image as a native image block; a voice note is what the recognizer
      // decodes); a resolved URL can expire, so pull now.
      if ((item.kind === 'image' || item.kind === 'voice') && url) {
        try {
          const res = await fetch(url)
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer())
            if (buf.length && buf.length <= MAX_MEDIA_BYTES) attachment.data = buf.toString('base64')
          }
        } catch (e) {
          log.debug({ err: errorMessage(e) }, 'image pull failed — placeholder stays')
        }
      }
      attachments.push(attachment)
    }
    const inbound: InboundMessage = {
      source,
      text: text || msg.content?.recognition || '',
      replyToMessageId: msg.msgId,
      ...(attachments.length ? { attachments } : {}),
    }
    try {
      const reply = await dispatchInbound(inbound)
      if (reply) await this.send(chatId, reply)
    } catch (e) {
      log.error({ err: errorMessage(e), chatId }, 'inbound handling failed')
    }
  }

  /** A remote image renders inline as markdown; a local file has no upload path
   *  on a session_webhook reply (hermes adapter.py:424 send_image). */
  sendImage = async (
    chatId: string,
    _image: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    const source = typeof metadata?.source === 'string' ? metadata.source : ''
    if (!/^https?:\/\//i.test(source)) {
      return { success: false, error: 'DingTalk session webhook replies cannot upload local images' }
    }
    const block = `![image](${source})`
    return this.send(chatId, caption ? `${caption}\n\n${block}` : block)
  }

  /** Reply via the session_webhook URL (adapter.py send parity). Each incoming
   *  message carries its own reply URL - the adapter caches it per chat. */
  send = async (chatId: string, content: string, _replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim()) return { success: true }
    const hook = this.webhooks.get(chatId)
    if (!hook || Date.now() >= hook.expiresAt) return { success: false, error: 'no valid session_webhook for chat' }
    try {
      // DingTalk session_webhook accepts markdown: {msgtype:"markdown", markdown:{title, text}}.
      // The webhook stays valid for the whole session window, so a long reply
      // goes out as several messages instead of being cut at the cap.
      for (const chunk of chunkMarkdown(content, MAX_MESSAGE_LENGTH)) {
        const res = await fetch(hook.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msgtype: 'markdown',
            markdown: { title: 'Lucky', text: chunk },
          }),
        })
        const json = (await res.json()) as { errcode?: number; errmsg?: string }
        if (json.errcode !== 0) return { success: false, error: `DingTalk ${json.errcode}: ${json.errmsg}` }
      }
      return { success: true }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  disconnect = (): Promise<void> => {
    this.stopped = true
    this.cleanup()
    return Promise.resolve()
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
    }, HEARTBEAT_MS)
    this.heartbeatTimer.unref()
  }

  /** Surface a transport death to the gateway, once per connection; a no-op
   *  once the connection is being torn down on purpose. */
  private reportLost(reason: string): void {
    if (this.stopped) return
    this.stopped = true
    this.onTransportLost?.(reason)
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
