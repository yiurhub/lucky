import { errorMessage } from '@lucky/util-core/errors.js'
/** Feishu (Lark) platform adapter - Hermes `plugins/platforms/feishu/adapter.py`
 *  core-behavior port. Webhook mode (Hermes connection_mode="webhook"): lucky
 *  mounts a POST endpoint that Feishu sends event callbacks to. Auth uses
 *  app_id + app_secret -> tenant_access_token (2h TTL, refreshed). Sends go to
 *  the Feishu Open API `/im/v1/messages`.
 *
 *  Core behaviors ported (Hermes adapter.py):
 *    - connect: get tenant_access_token + validate via /bot/v3/info
 *    - receive: POST callback -> URL verification (challenge) + im.message.receive_v1 -> InboundMessage
 *    - send: POST /im/v1/messages with tenant_access_token
 *    - editMessage: PUT /im/v1/messages/{message_id} (streaming progressive edit)
 *    - token refresh: re-fetch every ~1h45m (2h TTL margin)
 *
 *  Advanced Hermes features (encryption, WebSocket mode, cards, reactions,
 *  comments, group @mention policy, text batching) are documented follow-ups. */
import { createHash } from 'node:crypto'
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js'
import { secretEquals } from '../crypto.js'
import { chunkMarkdown } from '../markdown.js'
import type { PlatformConfig, SendResult } from '../types.js'
import logger from '../logger.js'

const log = logger('gateway:feishu')
const DEFAULT_DOMAIN = 'https://open.feishu.cn'
const TOKEN_REFRESH_MS = 105 * 60 * 1000 // 1h45m (2h token TTL margin)
const MAX_MESSAGE_LENGTH = 8000
/** A reply that looks like markdown goes out as a `post` message, whose `md`
 *  element the client renders (feishu `_MARKDOWN_HINT_RE`). */
const MARKDOWN_HINT = new RegExp('(^#{1,6}\\s)|(^\\s*[-*]\\s)|(^\\s*\\d+\\.\\s)|(^\\s*---+\\s*$)|(```)|(`[^`\\n]+`)|(\\*\\*[^*\\n].+?\\*\\*)|(~~[^~\\n].+?~~)|(\\*[^*\\n]+\\*)|(\\[[^\\]]+\\]\\([^)]+\\))|(^>\\s)', 'm')
/** `md` elements do not render tables at all — such a reply stays plain text
 *  rather than arriving blank (feishu `_MARKDOWN_TABLE_RE`). */
const MARKDOWN_TABLE = /^\|.*\|\n\|[-|: ]+\|/m
const FENCE_OPEN = /^```[^\n`]*\s*$/
const FENCE_CLOSE = /^```\s*$/

/** The message type + payload one chunk goes out as (feishu
 *  `_build_outbound_payload`). */
function outboundPayload(content: string): [string, unknown] {
  if (!MARKDOWN_HINT.test(content) || MARKDOWN_TABLE.test(content)) return ['text', { text: content }]
  return ['post', postPayload(content)]
}

/** Feishu post body: one `md` row per fence-delimited segment, because a code
 *  block inside one large `md` element makes the client swallow what follows
 *  it (feishu `_build_markdown_post_rows`). */
function postPayload(content: string): unknown {
  const rows: Array<Array<{ tag: string; text: string }>> = []
  let lines: string[] = []
  let inCode = false
  const flush = (): void => {
    const text = lines.join('\n')
    if (text.trim()) rows.push([{ tag: 'md', text }])
    lines = []
  }
  for (const line of content.split('\n')) {
    const stripped = line.trim()
    if (inCode ? FENCE_CLOSE.test(stripped) : FENCE_OPEN.test(stripped)) {
      if (!inCode) flush()
      inCode = !inCode
    }
    lines.push(line)
  }
  flush()
  return { zh_cn: { content: rows.length ? rows : [[{ tag: 'md', text: '' }]] } }
}

interface FeishuConfig {
  appId: string
  appSecret: string
  domainName?: string
  encryptKey?: string
  verificationToken?: string
}

export class FeishuAdapter implements BasePlatformAdapter {
  readonly kind = 'feishu'
  readonly displayName = '飞书 (Feishu)'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private cfg!: FeishuConfig
  private domain!: string
  private token: string | null = null
  private tokenTimer: ReturnType<typeof setInterval> | null = null

  constructor(instanceId: string) {
    this.platform = instanceId
  }

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    const appId = opts.config.extra.app_id as string | undefined
    const appSecret = opts.config.extra.app_secret as string | undefined
    if (!appId || !appSecret) {
      log.error('app_id/app_secret not configured')
      return false
    }
    this.cfg = {
      appId,
      appSecret,
      domainName: opts.config.extra.domain_name as string,
      encryptKey: opts.config.extra.encrypt_key as string,
      verificationToken: opts.config.extra.verification_token as string,
    }
    this.domain = this.cfg.domainName || DEFAULT_DOMAIN
    // The callback endpoint is public, so an instance that can present neither
    // a signature key nor a verification token cannot tell Feishu's callbacks
    // from anyone else's — it refuses to serve them at all (adapter.py:1730).
    if (!this.cfg.encryptKey && !this.cfg.verificationToken) {
      log.error('webhook mode requires encrypt_key or verification_token — refusing unsigned callbacks')
      return false
    }
    // Fetch + validate the tenant access token.
    const ok = await this.refreshToken()
    if (!ok) return false
    // Periodic refresh (2h TTL, refresh at 1h45m).
    this.tokenTimer = setInterval(() => void this.refreshOnSchedule(), TOKEN_REFRESH_MS)
    this.tokenTimer.unref()
    log.info('connected')
    return true
  }

  /** Scheduled refresh: a token the platform refuses is this transport's death
   *  signal — every send from here on fails, and the next refresh is an hour
   *  away. */
  private async refreshOnSchedule(): Promise<void> {
    if (await this.refreshToken()) return
    log.error('token refresh failed — reconnecting')
    this.onTransportLost?.('Feishu token refresh failed')
  }

  /** Fetch tenant_access_token from /auth/v3/tenant_access_token/internal (adapter.py:5476). */
  private async refreshToken(): Promise<boolean> {
    try {
      const res = await fetch(`${this.domain}/open-apis/auth/v3/tenant_access_token/internal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: this.cfg.appId, app_secret: this.cfg.appSecret }),
      })
      const json = (await res.json()) as { tenant_access_token?: string; msg?: string; code?: number }
      if (!json.tenant_access_token) {
        log.error({ msg: json.msg, code: json.code }, 'token fetch failed')
        return false
      }
      this.token = json.tenant_access_token
      return true
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'token fetch error')
      return false
    }
  }

  /** Whether one inbound callback really came from Feishu (adapter.py:3511
   *  token check + :3566 signature check). The payload's token must match, and
   *  `x-lark-signature` must equal SHA256(timestamp + nonce + encrypt_key +
   *  raw body) — the raw body, so the check runs before any re-serialisation.
   *  Either check failing refuses the request; connect() guarantees at least
   *  one of the two is configured. */
  verifyCallback(headers: Headers, rawBody: string, payload: unknown): boolean {
    if (this.cfg.verificationToken) {
      const body = payload as { header?: { token?: unknown }; token?: unknown }
      const raw = body.header?.token ?? body.token
      const token = typeof raw === 'string' ? raw : ''
      if (!secretEquals(token, this.cfg.verificationToken)) return false
    }
    if (this.cfg.encryptKey) {
      const timestamp = headers.get('x-lark-request-timestamp') ?? ''
      const nonce = headers.get('x-lark-request-nonce') ?? ''
      const signature = headers.get('x-lark-signature') ?? ''
      if (!timestamp || !nonce || !signature) return false
      const expected = createHash('sha256')
        .update(`${timestamp}${nonce}${this.cfg.encryptKey}${rawBody}`)
        .digest('hex')
      if (!secretEquals(expected, signature)) return false
    }
    return true
  }

  /** POST /im/v1/messages with tenant_access_token (adapter.py:1928 send parity).
   *  A reply longer than the cap is split, not cut. A streaming preview stays
   *  plain text: the message type is fixed when the message is created, so an
   *  edit cannot change it. */
  send = async (chatId: string, content: string, _replyTo?: string, metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim() || !this.token) {
      return { success: !content.trim(), error: !this.token ? 'no token' : undefined }
    }
    let last: SendResult = { success: false, error: 'empty reply' }
    for (const chunk of chunkMarkdown(content, MAX_MESSAGE_LENGTH)) {
      const [msgType, payload] = metadata?.preview === true ? ['text', { text: chunk }] : outboundPayload(chunk)
      last = await this.sendStructured(chatId, msgType, payload)
      // A post body the platform refuses still delivers as plain text.
      if (!last.success && msgType === 'post') last = await this.sendStructured(chatId, 'text', { text: chunk })
      if (!last.success) return last
    }
    return last
  }

  /** POST one structured (non-text) message — same endpoint, content is the
   *  platform's JSON payload object. */
  private async sendStructured(chatId: string, msgType: string, content: unknown): Promise<SendResult> {
    try {
      const res = await fetch(`${this.domain}/open-apis/im/v1/messages?receive_id_type=chat_id`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token ?? ''}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ receive_id: chatId, msg_type: msgType, content: JSON.stringify(content) }),
      })
      const json = (await res.json()) as { code?: number; msg?: string; data?: { message_id?: string } }
      if (json.code !== 0) return { success: false, error: `Feishu ${json.code}: ${json.msg}` }
      return { success: true, messageId: json.data?.message_id }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** PUT one structured message — the same body shape `send` posts, onto an
   *  existing message (更新消息). The type a message was created with cannot be
   *  changed, so a refused body is retried as plain text. */
  private async updateStructured(messageId: string, msgType: string, content: unknown): Promise<SendResult> {
    try {
      const res = await fetch(`${this.domain}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${this.token ?? ''}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ msg_type: msgType, content: JSON.stringify(content) }),
      })
      const json = (await res.json()) as { code?: number; msg?: string; data?: { message_id?: string } }
      if (json.code !== 0) return { success: false, error: `Feishu ${json.code}: ${json.msg}` }
      return { success: true, messageId: json.data?.message_id ?? messageId }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** 更新消息 (streaming progressive edit): the closing edit of a streamed
   *  reply goes out rendered like the ordinary send would, and degrades to
   *  plain text when the platform refuses the post body. */
  editMessage = async (
    _chatId: string,
    messageId: string,
    content: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    if (!this.token) return { success: false, error: 'no token' }
    const text = content.slice(0, MAX_MESSAGE_LENGTH)
    const [msgType, payload] = metadata?.finalize === true ? outboundPayload(text) : ['text', { text }]
    const result = await this.updateStructured(messageId, msgType, payload)
    if (result.success || msgType === 'text') return result
    return this.updateStructured(messageId, 'text', { text })
  }

  /** Upload-then-send: images via /im/v1/images (image_type=message ->
   *  image_key -> msg_type image), other files via /im/v1/files (file_type
   *  stream -> file_key -> msg_type file). The loader's 8MB item cap keeps
   *  uploads inside both endpoints' limits. */
  sendImage = async (
    chatId: string,
    image: Buffer | string,
    _caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    if (!this.token) return { success: false, error: 'no token' }
    const bytes = typeof image === 'string' ? Buffer.from(image, 'utf-8') : image
    const name = typeof metadata?.fileName === 'string' && metadata.fileName ? metadata.fileName : undefined
    try {
      if (!metadata?.document) {
        const form = new FormData()
        form.append('image_type', 'message')
        form.append('image', new Blob([new Uint8Array(bytes)]), name ?? 'image.png')
        const res = await fetch(`${this.domain}/open-apis/im/v1/images`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.token}` },
          body: form,
        })
        const json = (await res.json()) as { code?: number; msg?: string; data?: { image_key?: string } }
        if (json.code !== 0 || !json.data?.image_key) {
          return { success: false, error: `Feishu image upload ${json.code}: ${json.msg}` }
        }
        return await this.sendStructured(chatId, 'image', { image_key: json.data.image_key })
      }
      const form = new FormData()
      form.append('file_type', 'stream')
      form.append('file_name', name ?? 'file')
      form.append('file', new Blob([new Uint8Array(bytes)]), name ?? 'file')
      const res = await fetch(`${this.domain}/open-apis/im/v1/files`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}` },
        body: form,
      })
      const json = (await res.json()) as { code?: number; msg?: string; data?: { file_key?: string } }
      if (json.code !== 0 || !json.data?.file_key) {
        return { success: false, error: `Feishu file upload ${json.code}: ${json.msg}` }
      }
      return await this.sendStructured(chatId, 'file', { file_key: json.data.file_key })
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** Download one user-sent message resource (获取消息中的资源文件). The
   *  /im/v1/images download endpoint only serves bot-uploaded images, so
   *  inbound media always goes through the message-resource API. */
  async pullResource(
    messageId: string,
    fileKey: string,
    image: boolean,
  ): Promise<{ data: Buffer; mediaType?: string } | undefined> {
    if (!this.token) return undefined
    try {
      const res = await fetch(
        `${this.domain}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=${image ? 'image' : 'file'}`,
        { headers: { Authorization: `Bearer ${this.token}` } },
      )
      if (!res.ok) {
        log.warn({ status: res.status, fileKey }, 'resource download failed')
        return undefined
      }
      const data = Buffer.from(await res.arrayBuffer())
      if (!data.length) return undefined
      const mediaType = res.headers.get('content-type')?.split(';')[0]?.trim() ?? undefined
      return { data, ...(mediaType ? { mediaType } : {}) }
    } catch (e) {
      log.warn({ err: errorMessage(e), fileKey }, 'resource download error')
      return undefined
    }
  }

  disconnect = (): Promise<void> => {
    if (this.tokenTimer) {
      clearInterval(this.tokenTimer)
      this.tokenTimer = null
    }
    this.token = null
    return Promise.resolve()
  }
}
