import { errorMessage } from '@lucky/util-core/errors.js'
/** Telegram platform adapter — Hermes `plugins/platforms/telegram/adapter.py`
 *  `TelegramAdapter` core-behavior port. Uses the Bot API directly via fetch
 *  (no library dependency — the Bot API is a simple HTTPS endpoint, and calling
 *  it directly is the closest to the wire, matching the Hermes adapter's
 *  PTB-backed behavior without an abstraction layer).
 *
 *  Core behaviors ported (Hermes adapter.py):
 *    - connect: getUpdates long-polling loop (drop_pending_updates on cold boot)
 *    - inbound: message:text/photo → InboundMessage → gateway dispatchInbound
 *    - send: sendMessage with reply_to threading + MarkdownV2 + 4096-char chunking
 *    - sendImage: sendPhoto / sendAnimation (.gif URL) / sendDocument (multipart)
 *    - sendVoice: sendVoice bubble (Ogg/Opus, ffmpeg transcode) / sendAudio / document
 *    - sendVideo / sendDocument: multipart uploads
 *    - inbound: photo / voice / audio / video / document → base64 attachments
 *    - editMessage: editMessageText (streaming progressive edit)
 *    - sendTyping: sendChatAction typing
 *    - disconnect: stop the polling loop
 *
 *  Advanced Hermes features (rich text finalize, inline keyboards, forum topics,
 *  text batching) are documented follow-ups — each is a substantial port from
 *  the 8800-line Hermes adapter. */
import type { BasePlatformAdapter, SendMetadata } from '@lucky/gateway/base-adapter.js'
import type { PlatformConfig, SendResult, InboundAttachment, InboundMessage, SessionSource } from '@lucky/gateway/types.js'
import { chunkMarkdown, stripMarkdownV2, toMarkdownV2 } from '@lucky/gateway/markdown.js'
import { resolveBytes, transcodeBytesToOggOpus } from '@lucky/gateway/media.js'
import { deliverReply, dispatchInbound, streamSink } from '@lucky/gateway/index.js'
import logger from '@lucky/gateway/logger.js'

const log = logger('gateway:telegram')
const BOT_API_BASE = 'https://api.telegram.org'
const MAX_MESSAGE_LENGTH = 4096
const POLL_TIMEOUT_SECONDS = 30
/** Upper bound for one inbound file pulled through getFile (Bot API cap 20MB;
 *  the conversation only wants comfortably-sized media). */
const MAX_INBOUND_BYTES = 8 * 1024 * 1024
/** A rejection the poll cannot come back from — the token no longer works, so
 *  retrying it forever keeps a dead instance reported as connected. */
const AUTH_FAILURE = /unauthorized|forbidden/i
/** A closing edit sends text the preview may already be showing; Telegram
 *  answers that with "message is not modified", which is a no-op, not a
 *  failure (Hermes telegram/adapter.py:4886). */
const NOT_MODIFIED = /not modified/i
/** Hermes base.py:2909 _is_animation_url — an animated GIF URL, vs a static
 *  image (`.gif` in the path, before any query string). */
const isAnimationUrl = (url: string): boolean => url.toLowerCase().split('?')[0].endsWith('.gif')

interface TelegramMessage {
  message_id: number
  chat: { id: number; type: string; title?: string; username?: string }
  from?: { id: number; first_name?: string; username?: string }
  text?: string
  caption?: string
  photo?: Array<{ file_id: string; file_size?: number }>
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number }
  voice?: { file_id: string; file_size?: number; mime_type?: string }
  audio?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number }
  video?: { file_id: string; file_size?: number; mime_type?: string }
  reply_to_message?: { message_id: number }
}

/** One entry of a `getUpdates` result. */
interface TelegramUpdate {
  update_id: number
  message?: TelegramMessage
}

/** Call a Bot API method via fetch. Hermes parity: config.extra.base_url
 *  overrides the API host (for a local telegram-bot-api server, 2GB file cap).
 *  The `result` payload is per-method, so it comes back untyped and each caller
 *  asserts the shape it asked for. */
async function botApi(
  token: string,
  method: string,
  body: Record<string, unknown>,
  baseUrl?: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const base = baseUrl || BOT_API_BASE
  const res = await fetch(`${base}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  })
  const json = (await res.json()) as { ok: boolean; result?: unknown; description?: string }
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description ?? 'unknown error'}`)
  return json.result
}

export class TelegramAdapter implements BasePlatformAdapter {
  readonly kind = 'telegram'
  readonly displayName = 'Telegram'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private token!: string
  private baseUrl?: string
  private polling = false
  private offset = 0
  private pollAbort?: AbortController
  /** Run id of the live poll loop: a request already in flight when the loop
   *  is replaced returns into a loop that is no longer the current one. */
  private pollToken = 0
  private replyToMode: 'off' | 'first' | 'all' = 'first'
  /** Whether an inbound message lights the typing indicator — the switch the
   *  console offers for the platforms whose adapter implements sendTyping. */
  private typingEnabled = true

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
    this.baseUrl = opts.config.extra.base_url as string | undefined
    this.replyToMode = opts.config.replyToMode
    this.typingEnabled = opts.config.typingIndicator
    // Verify the token with getMe before starting the loop.
    try {
      const me = (await botApi(this.token, 'getMe', {}, this.baseUrl)) as { username?: string }
      log.info({ username: me.username }, 'connected')
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'getMe failed — invalid token?')
      return false
    }
    // Cold boot: drop pending updates (Hermes is_reconnect=false parity).
    if (!opts.isReconnect) {
      try {
        const updates = (await botApi(this.token, 'getUpdates', { offset: -1 }, this.baseUrl)) as TelegramUpdate[]
        if (updates[0]) this.offset = updates[0].update_id + 1
      } catch {
        /* ignore */
      }
    }
    this.polling = true
    void this.pollLoop(++this.pollToken)
    return true
  }

  /** Opaque read — control flow cannot narrow a flag {@link disconnect} sets. */
  private isPolling(): boolean {
    return this.polling
  }

  /** getUpdates long-polling loop (Hermes start_polling parity). Each update
   *  with a text or media message → InboundMessage → dispatchInbound. A failed
   *  poll is the transport's own death check: a rejection the token cannot
   *  recover from is reported, a transient one is retried here. */
  private async pollLoop(run: number): Promise<void> {
    while (this.polling && run === this.pollToken) {
      this.pollAbort = new AbortController()
      try {
        const updates = (await botApi(
          this.token,
          'getUpdates',
          { offset: this.offset, timeout: POLL_TIMEOUT_SECONDS },
          this.baseUrl,
          this.pollAbort.signal,
        )) as TelegramUpdate[]
        // Disconnected/replaced while the long-poll was in flight: its updates
        // belong to no live loop and must not advance this adapter's offset.
        if (!this.isPolling() || run !== this.pollToken) break
        for (const update of updates) {
          this.offset = update.update_id + 1
          const msg = update.message
          // A caption rides `caption`, not `text`, so media needs its own
          // admission — a photo, voice note, video or document (with or without
          // a caption) would otherwise be dropped here before the attachment
          // pull ever ran.
          if (msg && (msg.text || msg.caption || msg.photo?.length || msg.document || msg.voice || msg.audio || msg.video)) {
            void this.handleInbound(msg)
          }
        }
      } catch (e) {
        if (!this.isPolling() || run !== this.pollToken) break
        if (AUTH_FAILURE.test(errorMessage(e))) {
          this.polling = false
          log.error({ err: errorMessage(e) }, 'getUpdates rejected — reconnecting')
          this.onTransportLost?.(errorMessage(e))
          break
        }
        log.warn({ err: errorMessage(e) }, 'getUpdates failed — retrying')
        await new Promise(resolve => setTimeout(resolve, 3000))
      }
    }
  }

  /** Pull the message's media into base64 attachments — the largest photo
   *  wins, and a voice note, audio file, video or document rides its own
   *  entry. A pull that fails or overflows keeps a byte-less placeholder, so
   *  the turn still runs and the attachment is noted rather than dropped. */
  private async pullAttachments(msg: TelegramMessage): Promise<InboundAttachment[]> {
    const photo = msg.photo?.filter(p => (p.file_size ?? 0) <= MAX_INBOUND_BYTES).at(-1)
    const doc = msg.document && (msg.document.file_size ?? 0) <= MAX_INBOUND_BYTES ? msg.document : undefined
    const voice = msg.voice && (msg.voice.file_size ?? 0) <= MAX_INBOUND_BYTES ? msg.voice : undefined
    const audio = msg.audio && (msg.audio.file_size ?? 0) <= MAX_INBOUND_BYTES ? msg.audio : undefined
    const video = msg.video && (msg.video.file_size ?? 0) <= MAX_INBOUND_BYTES ? msg.video : undefined
    // Annotated rather than asserted: the ternary's literals would otherwise
    // widen to `string` and no longer fit the attachment's kind.
    const docKind: 'image' | 'file' = doc?.mime_type?.startsWith('image/') ? 'image' : 'file'
    const picks = [
      photo && { fileId: photo.file_id, kind: 'image' as const, mediaType: 'image/jpeg', name: 'photo.jpg' },
      voice && {
        fileId: voice.file_id,
        kind: 'voice' as const,
        mediaType: voice.mime_type ?? 'audio/ogg',
        name: 'voice.ogg',
      },
      audio && {
        fileId: audio.file_id,
        kind: 'voice' as const,
        mediaType: audio.mime_type ?? 'audio/mpeg',
        name: audio.file_name ?? 'audio.mp3',
      },
      video && {
        fileId: video.file_id,
        kind: 'video' as const,
        mediaType: video.mime_type ?? 'video/mp4',
        name: 'video.mp4',
      },
      doc && {
        fileId: doc.file_id,
        kind: docKind,
        mediaType: doc.mime_type ?? 'application/octet-stream',
        name: doc.file_name ?? 'document',
      },
    ].filter(p => !!p)
    const out: InboundAttachment[] = []
    for (const pick of picks) {
      const placeholder: InboundAttachment = { kind: pick.kind, mediaType: pick.mediaType, name: pick.name }
      try {
        const file = (await botApi(this.token, 'getFile', { file_id: pick.fileId }, this.baseUrl)) as {
          file_path?: string
        }
        const res = file.file_path
          ? await fetch(`${this.baseUrl || BOT_API_BASE}/file/bot${this.token}/${file.file_path}`)
          : undefined
        if (!res?.ok) {
          out.push(placeholder)
          continue
        }
        out.push({ ...placeholder, data: Buffer.from(await res.arrayBuffer()).toString('base64') })
      } catch (e) {
        log.warn({ err: errorMessage(e) }, 'attachment pull failed — noted without bytes')
        out.push(placeholder)
      }
    }
    return out
  }

  /** Build a SessionSource + InboundMessage from a Telegram message, dispatch
   *  to the agent, deliver the reply back. Hermes _handle_text_message parity. */
  private async handleInbound(msg: TelegramMessage): Promise<void> {
    const attachments = await this.pullAttachments(msg)
    const text = (msg.text ?? msg.caption ?? '').trim()
    if (!text && !attachments.length) return
    const source: SessionSource = {
      platform: this.platform,
      chatId: String(msg.chat.id),
      userId: msg.from ? String(msg.from.id) : undefined,
      name: msg.chat.title ?? msg.chat.username ?? msg.from?.first_name ?? msg.chat.id.toString(),
    }
    const inbound: InboundMessage = {
      source,
      text,
      replyToMessageId: msg.reply_to_message ? String(msg.reply_to_message.message_id) : undefined,
      ...(attachments.length ? { attachments } : {}),
    }
    try {
      if (this.typingEnabled) await this.sendTyping(String(msg.chat.id))
      const sink = streamSink(inbound)
      const reply = await dispatchInbound(inbound, sink.onDelta)
      if (reply) await deliverReply(inbound, reply, sink)
    } catch (e) {
      log.error({ err: errorMessage(e), chatId: msg.chat.id }, 'inbound handling failed')
      await this.send(String(msg.chat.id), `[error: ${errorMessage(e)}]`).catch(() => {})
    }
  }

  disconnect = (): Promise<void> => {
    this.polling = false
    this.pollToken++
    this.pollAbort?.abort()
    return Promise.resolve()
  }

  /** sendMessage with reply threading + MarkdownV2 + 4096-char chunking
   *  (Hermes send parity, adapter.py:4432). Reply threading follows
   *  replyToMode: off/first/all. */
  send = async (chatId: string, content: string, replyTo?: string, metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim()) return { success: true }
    const formatted = toMarkdownV2(content)
    // A streaming preview is one message its sink keeps editing, so it is never
    // split — escaping can push the formatted text past the cap, and the
    // closing edit replaces the whole preview anyway.
    const chunks =
      metadata?.preview === true
        ? [formatted.slice(0, MAX_MESSAGE_LENGTH)]
        : chunkMarkdown(formatted, MAX_MESSAGE_LENGTH)
    return this.postChunks(chatId, chunks, replyTo)
  }

  /** Send already-formatted chunks in order, returning the last message id (the
   *  one a streaming reply edits). A chunk Telegram refuses to parse falls back
   *  to its unescaped text, so a formatting rejection never loses an answer. */
  private async postChunks(chatId: string, chunks: string[], replyTo?: string): Promise<SendResult> {
    let lastId: string | undefined
    try {
      for (let i = 0; i < chunks.length; i++) {
        const replyToId = this.resolveReplyTo(replyTo, i, chunks.length)
        const params = (text: string, parse: boolean): Record<string, unknown> => ({
          chat_id: chatId,
          text,
          ...(parse ? { parse_mode: 'MarkdownV2' } : {}),
          ...(replyToId ? { reply_to_message_id: parseInt(replyToId, 10) } : {}),
        })
        let result: { message_id: number }
        try {
          result = (await botApi(this.token, 'sendMessage', params(chunks[i], true), this.baseUrl)) as {
            message_id: number
          }
        } catch {
          result = (await botApi(this.token, 'sendMessage', params(stripMarkdownV2(chunks[i]), false), this.baseUrl)) as {
            message_id: number
          }
        }
        lastId = String(result.message_id)
      }
      return { success: true, messageId: lastId }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  sendTyping = async (chatId: string): Promise<void> => {
    try {
      await botApi(this.token, 'sendChatAction', { chat_id: chatId, action: 'typing' }, this.baseUrl)
    } catch {
      /* non-fatal */
    }
  }

  /** Resolve a media source to bytes: a Buffer as-is, a string fetched (URL) or
   *  read (local path). */

  /** One multipart Bot API send: the named field carries the file, the caption
   *  rides the shared 1024-char cap (Hermes `_caption_1024`). */
  private async sendMultipart(
    method: string,
    field: string,
    chatId: string,
    bytes: Buffer,
    name: string,
    caption?: string,
    extra?: Record<string, string>,
  ): Promise<SendResult> {
    try {
      const form = new FormData()
      form.append('chat_id', chatId)
      if (caption) form.append('caption', caption.slice(0, 1024))
      for (const [key, value] of Object.entries(extra ?? {})) form.append(key, value)
      form.append(field, new Blob([bytes]), name)
      const res = await fetch(`${this.baseUrl || BOT_API_BASE}/bot${this.token}/${method}`, {
        method: 'POST',
        body: form,
      })
      const json = (await res.json()) as { ok: boolean; result?: { message_id: number }; description?: string }
      if (!json.ok) return { success: false, error: json.description ?? 'unknown error' }
      return { success: true, messageId: String(json.result?.message_id) }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** sendPhoto, or sendAnimation for a GIF URL — Telegram draws an animation
   *  inline where a photo would be a still (Hermes base.py:2893 send_animation). */
  sendImage = async (
    chatId: string,
    image: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    const name = (metadata?.fileName as string | undefined) ?? 'image.png'
    const document = metadata?.document === true
    if (document) return this.sendDocument(chatId, image, caption, metadata)
    try {
      const bytes = await resolveBytes(image)
      const animation = typeof image === 'string' && /^https?:\/\//i.test(image) && isAnimationUrl(image)
      return await this.sendMultipart(animation ? 'sendAnimation' : 'sendPhoto', animation ? 'animation' : 'photo',
        chatId, bytes, name, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** Native audio (Hermes adapter.py:5131 send_voice). sendVoice accepts only
   *  Ogg/Opus, so: an explicit voice-bubble request (the [[audio_as_voice]]
   *  marker → `metadata.isVoice`) transcodes via ffmpeg and sends a round
   *  bubble; without it the format decides — MP3/M4A go through sendAudio, and
   *  anything Telegram cannot play natively goes as a document. */
  sendVoice = async (
    chatId: string,
    audio: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      let bytes = await resolveBytes(audio)
      let name = (metadata?.fileName as string | undefined) ?? 'audio.ogg'
      const ext = name.includes('.') ? `.${name.split('.').pop()?.toLowerCase()}` : ''
      if (metadata?.isVoice === true && ext !== '.ogg' && ext !== '.opus') {
        const transcoded = await transcodeBytesToOggOpus(bytes, ext)
        if (transcoded !== null) {
          bytes = transcoded
          name = 'voice.ogg'
        }
      }
      const routed = name.toLowerCase().endsWith('.ogg') || name.toLowerCase().endsWith('.opus')
        ? ['sendVoice', 'voice'] as const
        : ['.mp3', '.m4a'].includes(ext)
          ? ['sendAudio', 'audio'] as const
          : null
      if (routed === null) return await this.sendDocument(chatId, bytes, caption, metadata)
      return await this.sendMultipart(routed[0], routed[1], chatId, bytes, name, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** Video as a native Telegram video message. Hermes additionally probes
   *  geometry and ships a JPEG thumbnail (adapter.py:5326) so large uploads
   *  don't come back as a 320x320 square tile — that probe needs ffprobe and is
   *  a documented follow-up; the send itself is identical. */
  sendVideo = async (
    chatId: string,
    video: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const bytes = await resolveBytes(video)
      const name = (metadata?.fileName as string | undefined) ?? 'video.mp4'
      return await this.sendMultipart('sendVideo', 'video', chatId, bytes, name, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** A file as a Telegram document attachment (Hermes adapter.py:5314). */
  sendDocument = async (
    chatId: string,
    file: Buffer | string,
    caption?: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    try {
      const bytes = await resolveBytes(file)
      const name = (metadata?.fileName as string | undefined) ?? 'file'
      return await this.sendMultipart('sendDocument', 'document', chatId, bytes, name, caption)
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** editMessageText (streaming progressive edit; Telegram allows ~a few
   *  edits/min per chat — the sink's throttle keeps below it). Mid-stream the
   *  preview stays plain; the closing edit of a streamed reply is MarkdownV2,
   *  like the ordinary send, and degrades to plain text if Telegram refuses
   *  the formatting. */
  editMessage = async (
    chatId: string,
    messageId: string,
    content: string,
    metadata?: SendMetadata,
  ): Promise<SendResult> => {
    const formatted = metadata?.finalize === true
    const text = (formatted ? toMarkdownV2(content) : content).slice(0, MAX_MESSAGE_LENGTH)
    const edit = (body: Record<string, unknown>) =>
      botApi(
        this.token,
        'editMessageText',
        { chat_id: chatId, message_id: parseInt(messageId, 10), ...body },
        this.baseUrl,
      )
    try {
      try {
        await edit({ text, ...(formatted ? { parse_mode: 'MarkdownV2' } : {}) })
      } catch (e) {
        if (!formatted) throw e
        await edit({ text: stripMarkdownV2(text) })
      }
      return { success: true, messageId }
    } catch (e) {
      // The message already shows this text — the edit has nothing to change.
      if (NOT_MODIFIED.test(errorMessage(e))) return { success: true, messageId }
      return { success: false, error: errorMessage(e) }
    }
  }

  /** reply_to resolution (Hermes _reply_to_message_id_for_send, adapter.py:1216):
   *  off → never; first → only first chunk; all → every chunk. */
  private resolveReplyTo(replyTo: string | undefined, chunkIndex: number, totalChunks: number): string | undefined {
    if (!replyTo) return undefined
    if (this.replyToMode === 'off') return undefined
    if (this.replyToMode === 'first' && chunkIndex > 0) return undefined
    void totalChunks
    return replyTo
  }
}
