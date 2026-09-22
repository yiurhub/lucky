/** Platform connector abstract base — Hermes `gateway/platforms/base.py`
 *  `BasePlatformAdapter` parity. Every platform (Telegram, Discord, …) implements
 *  this interface; the gateway's delivery router + inbound dispatcher talk to
 *  adapters through it, never to a concrete platform. The methods mirror the
 *  Python abstractmethods verbatim (connect/is_reconnect, disconnect, send,
 *  send_typing, send_image) so a TS adapter is a drop-in for the Python one. */
import type { PlatformConfig, SendResult } from './types.js'

/** Optional platform-specific send metadata (reply threading, parse mode,
 *  silent, etc.). Opaque to the gateway — the adapter interprets it. */
export type SendMetadata = Record<string, unknown>

export interface BasePlatformAdapter {
  /** Instance id this adapter serves — the identity every registry, message
   *  source and delivery target addresses. */
  readonly platform: string
  /** Adapter type (a `Platform` value), shared by every instance of it. */
  readonly kind: string
  /** Human-readable name for logs / the system-prompt connected-platforms list. */
  readonly displayName: string

  /** Connect to the platform and start receiving messages (base.py:3471).
   *  `isReconnect=false` on cold boot; `true` when the gateway re-establishes
   *  a dropped connection (adapters with a server-side update queue should
   *  preserve it so outage-period messages still deliver).
   *  Returns true on success. Never throws — failures land in the registry
   *  status so one broken platform never blocks the others. */
  connect(opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean>

  /** Transport-death report, assigned by the gateway before connect. The
   *  adapter calls it the moment receiving dies on its own — socket close or
   *  error, a rejected long-poll, an expired credential — so the gateway can
   *  re-establish the connection instead of reporting an instance as
   *  connected while its sends fail. Never called from `disconnect()`. */
  onTransportLost?: (reason: string) => void

  /** Disconnect + stop receiving (base.py:3491). */
  disconnect(): Promise<void>

  /** Send a text message to a chat (base.py:3496). Returns the message id on
   *  success so the streaming consumer can edit it in place for multi-chunk
   *  replies. */
  send(chatId: string, content: string, replyTo?: string, metadata?: SendMetadata): Promise<SendResult>

  /** Show a "typing…" / "is thinking…" indicator while the agent processes
   *  (base.py:3874 send_typing). Best-effort — platforms without an indicator
   *  no-op. */
  sendTyping?(chatId: string, metadata?: SendMetadata): Promise<void>

  /** Send an image (base.py:3972). Adapters without media support omit it. */
  sendImage?(chatId: string, image: Buffer | string, caption?: string, metadata?: SendMetadata): Promise<SendResult>

  /** Send audio as a native voice bubble (base.py:2940 send_voice). `source`
   *  is raw bytes or a URL/local path — one form per platform, the adapter
   *  converts what its API needs. Absent: the gateway answers with the
   *  in-chat "couldn't deliver" notice. */
  sendVoice?(chatId: string, audio: Buffer | string, caption?: string, metadata?: SendMetadata): Promise<SendResult>

  /** Send a video natively (base.py send_video). Absent: same notice. */
  sendVideo?(chatId: string, video: Buffer | string, caption?: string, metadata?: SendMetadata): Promise<SendResult>

  /** Send a file as a document (base.py send_document). The file name rides
   *  `metadata.fileName`. Absent: same notice. */
  sendDocument?(chatId: string, file: Buffer | string, caption?: string, metadata?: SendMetadata): Promise<SendResult>

  /** Edit a previously-sent message (streaming chunk replacement). Adapters
   *  that don't support editing re-send as a new message. */
  editMessage?(chatId: string, messageId: string, content: string, metadata?: SendMetadata): Promise<SendResult>

  /** Whether a request that arrived over the adapter's HTTP mount really came
   *  from the platform (signature / verification token over the raw body).
   *  Adapters mounted on a public path implement it; the gateway refuses a
   *  callback no adapter vouches for. */
  verifyCallback?(headers: Headers, rawBody: string, payload: unknown): boolean

  /** Whether this adapter requires an explicit finalize edit to close a
   *  streamed message (base.py:3523 REQUIRES_EDIT_FINALIZE). Default false. */
  readonly requiresEditFinalize?: boolean
}

/** Factory that constructs an adapter for one instance. Registered once per
 *  adapter type; the registry calls it with the instance's own config and id. */
export type PlatformAdapterFactory = (config: PlatformConfig, instanceId: string) => BasePlatformAdapter
