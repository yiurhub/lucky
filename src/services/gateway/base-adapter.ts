/** Platform connector abstract base — Hermes `gateway/platforms/base.py`
 *  `BasePlatformAdapter` parity. Every platform (Telegram, Discord, …) implements
 *  this interface; the gateway's delivery router + inbound dispatcher talk to
 *  adapters through it, never to a concrete platform. The methods mirror the
 *  Python abstractmethods verbatim (connect/is_reconnect, disconnect, send,
 *  send_typing, send_image) so a TS adapter is a drop-in for the Python one. */
import type { PlatformConfig, SendResult } from "./types.js";

/** Optional platform-specific send metadata (reply threading, parse mode,
 *  silent, etc.). Opaque to the gateway — the adapter interprets it. */
export type SendMetadata = Record<string, unknown>;

export interface BasePlatformAdapter {
  /** Platform identifier (matches a `Platform` value). */
  readonly platform: string;
  /** Human-readable name for logs / the system-prompt connected-platforms list. */
  readonly displayName: string;

  /** Connect to the platform and start receiving messages (base.py:3471).
   *  `isReconnect=false` on cold boot; `true` when the reconnect watcher
   *  re-establishes a dropped connection (adapters with a server-side update
   *  queue should preserve it so outage-period messages still deliver).
   *  Returns true on success. Never throws — failures land in the registry
   *  status so one broken platform never blocks the others. */
  connect(opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean>;

  /** Disconnect + stop receiving (base.py:3491). */
  disconnect(): Promise<void>;

  /** Send a text message to a chat (base.py:3496). Returns the message id on
   *  success so the streaming consumer can edit it in place for multi-chunk
   *  replies. */
  send(chatId: string, content: string, replyTo?: string, metadata?: SendMetadata): Promise<SendResult>;

  /** Show a "typing…" / "is thinking…" indicator while the agent processes
   *  (base.py:3874 send_typing). Best-effort — platforms without an indicator
   *  no-op. */
  sendTyping?(chatId: string, metadata?: SendMetadata): Promise<void>;

  /** Send an image (base.py:3972). Adapters without media support omit it. */
  sendImage?(chatId: string, image: Buffer | string, caption?: string, metadata?: SendMetadata): Promise<SendResult>;

  /** Edit a previously-sent message (streaming chunk replacement). Adapters
   *  that don't support editing re-send as a new message. */
  editMessage?(chatId: string, messageId: string, content: string, metadata?: SendMetadata): Promise<SendResult>;

  /** Whether this adapter requires an explicit finalize edit to close a
   *  streamed message (base.py:3523 REQUIRES_EDIT_FINALIZE). Default false. */
  readonly requiresEditFinalize?: boolean;
}

/** Factory that constructs an adapter from a PlatformConfig. Registered by each
 *  platform module; the registry looks one up by platform name at boot. */
export type PlatformAdapterFactory = (config: PlatformConfig) => BasePlatformAdapter;
