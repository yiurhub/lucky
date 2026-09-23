/** Platform connector abstract base — Hermes `gateway/platforms/base.py`
 *  `BasePlatformAdapter` parity. Every platform (Telegram, Discord, …) implements
 *  this interface; the gateway's delivery router + inbound dispatcher talk to
 *  adapters through it, never to a concrete platform. The methods mirror the
 *  Python abstractmethods verbatim (connect/is_reconnect, disconnect, send,
 *  send_typing, send_image) so a TS adapter is a drop-in for the Python one. */
import type { PlatformConfig, SendResult, VoiceMode } from './types.js'

/** Optional platform-specific send metadata (reply threading, parse mode,
 *  silent, etc.). Opaque to the gateway — the adapter interprets it. */
export type SendMetadata = Record<string, unknown>

/** One voice channel, as much of it as a join needs to name it back. */
export interface VoiceChannelRef {
  id: string
  name: string
}

/** Who is in the bot's voice channel (Hermes `get_voice_channel_info`). Its
 *  `is_speaking` flags come from Hermes' audio receiver; an adapter with no
 *  receiving half does not report them. */
export interface VoiceChannelInfo {
  channelName: string
  memberCount: number
  members: Array<{ userId: string; displayName: string }>
}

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

  /** Join (or move to) the voice channel a chat asked for, returning false when
   *  the handshake failed (Hermes `join_voice_channel`, adapter.py:3546).
   *  `textChannelId` is the chat the join came from — where the inactivity
   *  notice posts. Absent: the platform has no voice channels, and
   *  `/voice channel` answers that it is unsupported. */
  joinVoiceChannel?(guildId: string, channelId: string, textChannelId?: string): Promise<boolean>

  /** Disconnect from a guild's voice channel and drop the state the join made
   *  (base.py's voice half, Hermes adapter.py:3585). */
  leaveVoiceChannel?(guildId: string): Promise<void>

  /** Play one clip in the connected voice channel, resolving once it has been
   *  spoken so replies serialize (Hermes adapter.py:3617). False when not
   *  connected or the audio could not be decoded. */
  playInVoiceChannel?(guildId: string, audio: Buffer): Promise<boolean>

  /** Whether the bot is connected to a voice channel in this guild. */
  isInVoiceChannel?(guildId: string): boolean

  /** The voice channel a guild member is currently in (adapter.py:3690), for
   *  the join `/voice channel` performs on the caller's behalf. */
  getUserVoiceChannel?(guildId: string, userId: string): Promise<VoiceChannelRef | undefined>

  /** Who is in the bot's voice channel (adapter.py:3757). Undefined when the
   *  bot is not connected to one. */
  getVoiceChannelInfo?(guildId: string): Promise<VoiceChannelInfo | undefined>

  /** The chat whose `/voice` mode the inactivity timer reads — an explicit
   *  `off` keeps the bot in the channel instead of disconnecting it
   *  (adapter.py:3730). */
  voiceModeGetter?: (chatId: string) => Promise<VoiceMode | undefined>

  /** Raised after the inactivity timer disconnected: the gateway clears that
   *  chat's voice mode (run_voice.py:198). */
  onVoiceDisconnect?: (chatId: string) => void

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
