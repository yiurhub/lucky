import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { errorMessage } from '@lucky/util-core/errors.js'
/** WeChat (微信) iLink Bot platform adapter - Hermes
 *  `gateway/platforms/weixin.py` `WeixinAdapter` core-behavior port. Uses HTTP
 *  long-polling (`ilink/bot/getupdates`, 35s timeout) for inbound + the iLink
 *  sendmessage API for outbound. Every reply must echo the latest
 *  `context_token` for the peer (per-peer, disk-backed in Hermes).
 *
 *  Auth: Bearer token (config.token or WEIXIN_TOKEN env).
 *  Base URL: https://ilinkai.weixin.qq.com (configurable via extra.base_url).
 *
 *  Media rides the iLink CDN: an outbound file asks `ilink/bot/getuploadurl`
 *  for a URL, uploads its AES-128-ECB ciphertext, and sends the returned
 *  `encrypt_query_param` as the item's media block; an inbound item's media
 *  block downloads and decrypts the same way (weixin.py `_send_file` /
 *  `_download_and_decrypt_media`).
 *
 *  Advanced Hermes features (QR onboarding, typing state machine, disk-backed
 *  context_token store) are follow-ups. */
import type { BasePlatformAdapter, SendMetadata } from '@lucky/gateway/base-adapter.js'
import type { PlatformConfig, SendResult, InboundAttachment, InboundMessage, SessionSource } from '@lucky/gateway/types.js'
import { chunkMarkdown } from '@lucky/gateway/markdown.js'
import { MAX_MEDIA_BYTES, resolveBytes, silkToWav } from '@lucky/gateway/media.js'
import { dispatchInbound } from '@lucky/gateway/index.js'
import logger from '@lucky/gateway/logger.js'

const log = logger('gateway:weixin')
const ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com'
const WEIXIN_CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c'
const MSG_TYPE_BOT = 2
const MSG_STATE_FINISH = 2
/** item_list entry types (weixin.py:59). */
const ITEM_TEXT = 1
const ITEM_IMAGE = 2
const ITEM_VOICE = 3
const ITEM_FILE = 4
const ITEM_VIDEO = 5
/** getuploadurl media_type (weixin.py:58). `voice` has no entry: a native
 *  voice bubble is not proven-working on iLink, so audio ships as a file
 *  (weixin.py:1113). */
const MEDIA_IMAGE = 1
const MEDIA_VIDEO = 2
const MEDIA_FILE = 3
const MAX_MESSAGE_LENGTH = 2000

/** One iLink media block — the `media` object an item carries both ways. */
interface WeixinMedia {
  encrypt_query_param?: string
  aes_key?: string
  encrypt_type?: number
  full_url?: string
}

/** One item of a message's `item_list`: text, or a media item under its own
 *  type-specific key. */
interface WeixinItem {
  type?: number
  text_item?: { text?: string }
  image_item?: { media?: WeixinMedia; aeskey?: string; mid_size?: number }
  voice_item?: {
    media?: WeixinMedia
    text?: string
    encode_type?: number
    sample_rate?: number
    bits_per_sample?: number
    playtime?: number
  }
  file_item?: { media?: WeixinMedia; file_name?: string; len?: string }
  video_item?: { media?: WeixinMedia; video_md5?: string; video_size?: number; play_length?: number }
}

/** One inbound iLink message — the `getupdates` payload's per-message shape. */
interface WeixinInbound {
  from_user_id?: string
  user_id?: string
  item_list?: WeixinItem[]
  text?: string
  context_token?: string
}

/** The item key + attachment kind each media item type maps to
 *  (weixin.py `_INBOUND_MEDIA`). */
const INBOUND_MEDIA: Record<number, { key: keyof WeixinItem; kind: 'image' | 'video' | 'file' | 'voice'; mime?: string }> = {
  [ITEM_IMAGE]: { key: 'image_item', kind: 'image', mime: 'image/jpeg' },
  [ITEM_VIDEO]: { key: 'video_item', kind: 'video', mime: 'video/mp4' },
  [ITEM_FILE]: { key: 'file_item', kind: 'file' },
  [ITEM_VOICE]: { key: 'voice_item', kind: 'voice', mime: 'audio/silk' },
}

/** AES-128-ECB encrypt with PKCS#7 padding (weixin.py `_aes128_ecb_encrypt`);
 *  Node's cipher does the padding when autoPadding is left on. */
function aesEncrypt(plaintext: Uint8Array, key: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  return Buffer.concat([cipher.update(plaintext), cipher.final()])
}

/** AES-128-ECB decrypt, stripping PKCS#7 only when the padding is well-formed
 *  (weixin.py `_aes128_ecb_decrypt`). */
function aesDecrypt(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = createDecipheriv('aes-128-ecb', key, null)
  decipher.setAutoPadding(false)
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  const pad = padded.length ? padded[padded.length - 1] : 0
  if (pad >= 1 && pad <= 16 && padded.subarray(-pad).every(b => b === pad)) return padded.subarray(0, padded.length - pad)
  return padded
}

/** The aes key the API passes as base64: usually base64(hex string), sometimes
 *  base64(raw 16 bytes) (weixin.py `_parse_aes_key`). */
function parseAesKey(b64: string): Buffer | null {
  const decoded = Buffer.from(b64, 'base64')
  if (decoded.length === 16) return decoded
  if (decoded.length === 32) {
    const text = decoded.toString('ascii')
    if (/^[0-9a-fA-F]{32}$/.test(text)) return Buffer.from(text, 'hex')
  }
  return null
}

/** The media item one outbound file goes out as (weixin.py `_ITEM_SHAPES`). */
function mediaItem(
  type: number,
  media: WeixinMedia,
  sizes: { ciphertextSize: number; plaintextSize: number; filename: string; rawfilemd5: string },
): WeixinItem {
  switch (type) {
    case ITEM_FILE:
      return { type, file_item: { media, file_name: sizes.filename, len: String(sizes.plaintextSize) } }
    case ITEM_IMAGE:
      return { type, image_item: { media, mid_size: sizes.ciphertextSize } }
    case ITEM_VIDEO:
      return { type, video_item: { media, video_size: sizes.ciphertextSize, play_length: 0, video_md5: sizes.rawfilemd5 } }
    default:
      return { type, voice_item: { media, encode_type: 6, sample_rate: 24000, bits_per_sample: 16, playtime: 0 } }
  }
}

export class WeixinAdapter implements BasePlatformAdapter {
  readonly kind = 'weixin'
  readonly displayName = '微信 (WeChat)'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private token!: string
  private baseUrl!: string
  private cdnBaseUrl!: string
  private clientId!: string
  private polling = false
  private pollAbort?: AbortController
  /** Run id of the live poll loop: a request already in flight when the loop
   *  is replaced returns into a loop that is no longer the current one. */
  private pollToken = 0
  /** Per-peer context_token (every reply must echo the latest one). */
  private contextTokens = new Map<string, string>()

  constructor(instanceId: string) {
    this.platform = instanceId
  }

  connect = (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    const extra = opts.config.extra
    this.token = opts.config.token || (extra.token as string) || process.env.WEIXIN_TOKEN || ''
    this.baseUrl = ((extra.base_url as string) || process.env.WEIXIN_BASE_URL || ILINK_BASE_URL).replace(/\/+$/, '')
    this.cdnBaseUrl = ((extra.cdn_base_url as string) || WEIXIN_CDN_BASE_URL).replace(/\/+$/, '')
    this.clientId = (extra.client_id as string) || ''
    if (!this.token) {
      log.error('no token configured')
      return Promise.resolve(false)
    }
    this.polling = true
    void this.pollLoop(++this.pollToken)
    log.info('connected (long-polling started)')
    return Promise.resolve(true)
  }

  /** Long-poll getupdates (Hermes _poll_task parity). Each update -> InboundMessage.
   *  A rejected poll is the transport's own death check: an auth refusal is
   *  reported (a stale token never recovers by retrying), a transient one is
   *  retried here. */
  private async pollLoop(run: number): Promise<void> {
    while (this.polling && run === this.pollToken) {
      this.pollAbort = new AbortController()
      try {
        const res = await fetch(`${this.baseUrl}/ilink/bot/getupdates`, {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ client_id: this.clientId }),
          signal: this.pollAbort.signal,
        })
        // Long-poll returns 200 with updates (or a timeout body when idle).
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            this.polling = false
            log.error({ status: res.status }, 'getupdates refused — reconnecting')
            this.onTransportLost?.(`WeChat getupdates ${res.status}`)
            break
          }
          log.warn({ status: res.status }, 'getupdates non-200')
          await this.sleep(3000)
          continue
        }
        const data = (await res.json()) as { messages?: WeixinInbound[]; errcode?: number }
        if (data.errcode && data.errcode !== 0) {
          log.warn({ errcode: data.errcode }, 'getupdates error')
          await this.sleep(5000)
          continue
        }
        for (const msg of data.messages ?? []) void this.handleInbound(msg)
      } catch (e) {
        if (!this.polling || run !== this.pollToken) break
        if (!(e instanceof Error && e.name === 'AbortError')) {
          log.warn({ err: errorMessage(e) }, 'getupdates failed')
          await this.sleep(3000)
        }
      }
    }
  }

  /** Download + decrypt one inbound media item (weixin.py `_download_and_decrypt_media`):
   *  the CDN URL comes from the item's `encrypt_query_param`, and the bytes are
   *  AES-128-ECB encrypted under the item's own aes key. */
  private async pullMedia(item: WeixinItem): Promise<{ data: Buffer; kind: InboundAttachment['kind']; name?: string; mime?: string } | undefined> {
    const spec = item.type === undefined ? undefined : INBOUND_MEDIA[item.type]
    if (!spec) return undefined
    const payload = (item[spec.key] ?? {}) as { media?: WeixinMedia; file_name?: string; aeskey?: string }
    const media = payload.media ?? {}
    const name = payload.file_name
    try {
      const url = media.encrypt_query_param
        ? `${this.cdnBaseUrl}/download?encrypted_query_param=${encodeURIComponent(media.encrypt_query_param)}`
        : media.full_url
      if (!url) return undefined
      const res = await fetch(url)
      if (!res.ok) return undefined
      let data: Buffer = Buffer.from(await res.arrayBuffer())
      // An image item may carry a raw hex `aeskey` beside the media block.
      const keyB64 = item.image_item?.aeskey
        ? Buffer.from(item.image_item.aeskey, 'hex').toString('base64')
        : media.aes_key
      const key = keyB64 ? parseAesKey(keyB64) : null
      if (key) data = aesDecrypt(data, key)
      // WeChat voice is SILK too (hermes decodes it the same way): decoded
      // before it is measured, since the WAV it becomes is what is read.
      if (spec.kind === 'voice') data = await silkToWav(data)
      if (!data.length || data.length > MAX_MEDIA_BYTES) return undefined
      return { data, kind: spec.kind, ...(name ? { name } : {}), ...(spec.mime ? { mime: spec.mime } : {}) }
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'inbound media download failed')
      return undefined
    }
  }

  /** Parse an inbound iLink message -> InboundMessage -> agent -> reply (Hermes parity).
   *  A media item downloads and decrypts into an attachment; its own text item
   *  carries the caption when there is one. */
  private async handleInbound(msg: WeixinInbound): Promise<void> {
    const fromUserId = msg.from_user_id ?? msg.user_id
    const text = msg.item_list?.find(i => i.type === ITEM_TEXT)?.text_item?.text ?? msg.text ?? ''
    const attachments: InboundAttachment[] = []
    for (const item of msg.item_list ?? []) {
      const pulled = await this.pullMedia(item)
      if (!pulled) continue
      attachments.push({
        kind: pulled.kind,
        ...(pulled.name ? { name: pulled.name } : {}),
        ...(pulled.mime ? { mediaType: pulled.mime } : {}),
        data: pulled.data.toString('base64'),
      })
    }
    if (!fromUserId || (!text.trim() && !attachments.length)) return
    // Cache the context_token for this peer (replies must echo it).
    if (msg.context_token) this.contextTokens.set(fromUserId, msg.context_token)
    const source: SessionSource = {
      platform: this.platform,
      chatId: fromUserId,
      userId: fromUserId,
      name: fromUserId,
    }
    const inbound: InboundMessage = { source, text, ...(attachments.length ? { attachments } : {}) }
    try {
      const reply = await dispatchInbound(inbound)
      if (reply) await this.send(fromUserId, reply)
    } catch (e) {
      log.error({ err: errorMessage(e), fromUserId }, 'inbound handling failed')
    }
  }

  /** POST ilink/bot/sendmessage with iLink message format + context_token (Hermes _send_message parity). */
  send = async (chatId: string, content: string, _replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim()) return { success: true }
    for (const chunk of chunkMarkdown(content, MAX_MESSAGE_LENGTH)) {
      const result = await this.sendOne(chatId, chunk)
      if (!result.success) return result
    }
    return { success: true }
  }

  /** One text message — Weixin carries no markdown type, so the reply arrives
   *  as written and only the length splits it. */
  private async sendOne(chatId: string, content: string): Promise<SendResult> {
    try {
      const message = {
        from_user_id: '',
        to_user_id: chatId,
        client_id: this.clientId,
        message_type: MSG_TYPE_BOT,
        message_state: MSG_STATE_FINISH,
        item_list: [{ type: ITEM_TEXT, text_item: { text: content } }],
        ...(this.contextTokens.get(chatId) ? { context_token: this.contextTokens.get(chatId) } : {}),
      }
      const res = await fetch(`${this.baseUrl}/ilink/bot/sendmessage`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ msg: message }),
      })
      const json = (await res.json()) as { errcode?: number; errmsg?: string }
      if (json.errcode && json.errcode !== 0) {
        return { success: false, error: `WeChat ${json.errcode}: ${json.errmsg}` }
      }
      return { success: true }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** One outbound media file (weixin.py `_send_file`): ask iLink for an upload
   *  URL, POST the AES-128-ECB ciphertext to the CDN, then send the returned
   *  `encrypt_query_param` as the item's media block. */
  private async sendFile(
    chatId: string,
    bytes: Uint8Array,
    name: string,
    type: number,
    caption?: string,
  ): Promise<SendResult> {
    try {
      const plaintext = Buffer.from(bytes)
      const filekey = randomBytes(16).toString('hex')
      const aesKey = randomBytes(16)
      const ciphertext = aesEncrypt(plaintext, aesKey)
      const rawsize = plaintext.length
      const rawfilemd5 = createHash('md5').update(plaintext).digest('hex')
      // iLink sizes the ciphertext to a 16-byte boundary.
      const filesize = Math.ceil((rawsize + 16) / 16) * 16
      const upload = await this.post<{ upload_param?: string; upload_full_url?: string }>('/ilink/bot/getuploadurl', {
        filekey, media_type: type, to_user_id: chatId, rawsize, rawfilemd5, filesize, no_need_thumb: true,
        aeskey: aesKey.toString('hex'),
      })
      const uploadUrl = upload.upload_full_url
        || (upload.upload_param
          ? `${this.cdnBaseUrl}/upload?encrypted_query_param=${encodeURIComponent(upload.upload_param)}&filekey=${encodeURIComponent(filekey)}`
          : '')
      if (!uploadUrl) return { success: false, error: 'getUploadUrl returned neither upload_param nor upload_full_url' }
      const up = await fetch(uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: ciphertext,
      })
      const encryptedParam = up.headers.get('x-encrypted-param')
      if (!encryptedParam) {
        return { success: false, error: `CDN upload ${up.status}: ${(await up.text()).slice(0, 200)}` }
      }
      const media: WeixinMedia = {
        encrypt_query_param: encryptedParam,
        // iLink expects base64(hex string), not base64(raw bytes) — otherwise
        // images render as grey boxes (weixin.py:1612).
        aes_key: Buffer.from(aesKey.toString('hex'), 'ascii').toString('base64'),
        encrypt_type: 1,
      }
      const item = mediaItem(type, media, {
        ciphertextSize: ciphertext.length, plaintextSize: rawsize, filename: name, rawfilemd5,
      })
      const items: WeixinItem[][] = [[item]]
      if (caption?.trim()) items.unshift([{ type: ITEM_TEXT, text_item: { text: caption } }])
      let last: SendResult = { success: true }
      for (const itemList of items) {
        last = await this.sendItems(chatId, itemList)
        if (!last.success) return last
      }
      return last
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** One item_list message, echoing the peer's context_token (weixin.py `_send_items`). */
  private async sendItems(chatId: string, itemList: WeixinItem[]): Promise<SendResult> {
    const message = {
      from_user_id: '',
      to_user_id: chatId,
      client_id: this.clientId,
      message_type: MSG_TYPE_BOT,
      message_state: MSG_STATE_FINISH,
      item_list: itemList,
      ...(this.contextTokens.get(chatId) ? { context_token: this.contextTokens.get(chatId) } : {}),
    }
    try {
      const res = await fetch(`${this.baseUrl}/ilink/bot/sendmessage`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ msg: message }),
      })
      const json = (await res.json()) as { errcode?: number; errmsg?: string; ret?: number }
      if ((json.errcode && json.errcode !== 0) || (json.ret && json.ret !== 0)) {
        return { success: false, error: `WeChat ${json.errcode ?? json.ret}: ${json.errmsg ?? ''}` }
      }
      return { success: true }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }


  /** An image rides the image item (weixin.py `_outbound_media_builder`). */
  sendImage = async (
    chatId: string,
    image: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const name = (metadata?.fileName as string | undefined) ?? 'image.jpg'
      const bytes = await resolveBytes(image)
      const type = metadata?.document === true ? MEDIA_FILE : MEDIA_IMAGE
      return await this.sendFile(chatId, bytes, name, type, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** Audio ships as a file attachment: a native voice bubble is not
   *  proven-working on iLink, while the attachment at least plays
   *  (weixin.py:1113 send_voice). */
  sendVoice = async (
    chatId: string,
    audio: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const name = (metadata?.fileName as string | undefined) ?? 'audio.silk'
      const bytes = await resolveBytes(audio)
      return await this.sendFile(chatId, bytes, name, MEDIA_FILE, caption || '[voice message as attachment]')
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** A video rides the video item (weixin.py:1111 send_video). */
  sendVideo = async (
    chatId: string,
    video: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const name = (metadata?.fileName as string | undefined) ?? 'video.mp4'
      const bytes = await resolveBytes(video)
      return await this.sendFile(chatId, bytes, name, MEDIA_VIDEO, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** Any file rides the file item (weixin.py:1105 send_document). */
  sendDocument = async (
    chatId: string,
    file: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const name = (metadata?.fileName as string | undefined) ?? 'file'
      const bytes = await resolveBytes(file)
      return await this.sendFile(chatId, bytes, name, MEDIA_FILE, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** POST one iLink API endpoint with the auth headers (weixin.py `_api_post`). */
  private async post<T>(endpoint: string, payload: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${this.baseUrl}${endpoint}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(payload),
    })
    return (await res.json()) as T
  }

  /** iLink auth headers (AuthorizationType: ilink_bot_token + Bearer). */
  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json', AuthorizationType: 'ilink_bot_token' }
    if (this.token) h['Authorization'] = `Bearer ${this.token}`
    return h
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  disconnect = (): Promise<void> => {
    this.polling = false
    this.pollToken++
    this.pollAbort?.abort()
    return Promise.resolve()
  }
}
