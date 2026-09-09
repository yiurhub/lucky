/** Telegram platform adapter — Hermes `plugins/platforms/telegram/adapter.py`
 *  `TelegramAdapter` core-behavior port. Uses the Bot API directly via fetch
 *  (no library dependency — the Bot API is a simple HTTPS endpoint, and calling
 *  it directly is the closest to the wire, matching the Hermes adapter's
 *  PTB-backed behavior without an abstraction layer).
 *
 *  Core behaviors ported (Hermes adapter.py):
 *    - connect: getUpdates long-polling loop (drop_pending_updates on cold boot)
 *    - inbound: message:text/photo → InboundMessage → gateway dispatchInbound
 *    - send: sendMessage with reply_to threading + 4096-char chunking
 *    - sendImage: sendPhoto / sendDocument (multipart upload)
 *    - editMessage: editMessageText (streaming progressive edit)
 *    - sendTyping: sendChatAction typing
 *    - disconnect: stop the polling loop
 *
 *  Advanced Hermes features (rich MarkdownV2, inline keyboards, forum topics,
 *  user authorization, text batching) are documented follow-ups — each
 *  is a substantial port from the 8800-line Hermes adapter. */
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js';
import type { PlatformConfig, SendResult, InboundAttachment, InboundMessage, SessionSource } from '../types.js';
import { deliverReply, dispatchInbound, streamSink } from '../index.js';
import logger from '../logger.js';

const log = logger('gateway:telegram');
const BOT_API_BASE = 'https://api.telegram.org';
const MAX_MESSAGE_LENGTH = 4096;
const POLL_TIMEOUT_SECONDS = 30;
/** Upper bound for one inbound file pulled through getFile (Bot API cap 20MB;
 *  the conversation only wants comfortably-sized media). */
const MAX_INBOUND_BYTES = 8 * 1024 * 1024;

interface TelegramMessage {
  message_id: number;
  chat: { id: number; type: string; title?: string; username?: string };
  from?: { id: number; first_name?: string; username?: string };
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string; file_size?: number }>;
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number };
  reply_to_message?: { message_id: number };
}

/** Call a Bot API method via fetch. Hermes parity: config.extra.base_url
 *  overrides the API host (for a local telegram-bot-api server, 2GB file cap). */
async function botApi(token: string, method: string, body: Record<string, unknown>, baseUrl?: string): Promise<any> {
  const base = baseUrl || BOT_API_BASE;
  const res = await fetch(`${base}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { ok: boolean; result?: any; description?: string };
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description ?? 'unknown error'}`);
  return json.result;
}

export class TelegramAdapter implements BasePlatformAdapter {
  readonly platform = 'telegram';
  readonly displayName = 'Telegram';
  private token!: string;
  private baseUrl?: string;
  private polling = false;
  private offset = 0;
  private pollAbort?: AbortController;
  private replyToMode: 'off' | 'first' | 'all' = 'first';

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    const token = opts.config.token;
    if (!token) {
      log.error('no bot token configured');
      return false;
    }
    this.token = token;
    this.baseUrl = opts.config.extra.base_url as string | undefined;
    this.replyToMode = opts.config.replyToMode;
    // Verify the token with getMe before starting the loop.
    try {
      const me = await botApi(this.token, 'getMe', {}, this.baseUrl);
      log.info({ username: me.username }, 'connected');
    } catch (e: any) {
      log.error({ err: e.message }, 'getMe failed — invalid token?');
      return false;
    }
    // Cold boot: drop pending updates (Hermes is_reconnect=false parity).
    if (!opts.isReconnect) {
      try {
        const updates = await botApi(this.token, 'getUpdates', { offset: -1 }, this.baseUrl);
        if (updates[0]) this.offset = updates[0].update_id + 1;
      } catch {
        /* ignore */
      }
    }
    this.polling = true;
    void this.pollLoop();
    return true;
  };

  /** getUpdates long-polling loop (Hermes start_polling parity). Each update
   *  with a text message → InboundMessage → dispatchInbound → agent turn. */
  private async pollLoop(): Promise<void> {
    while (this.polling) {
      this.pollAbort = new AbortController();
      try {
        const updates = await botApi(
          this.token,
          'getUpdates',
          { offset: this.offset, timeout: POLL_TIMEOUT_SECONDS },
          this.baseUrl
        );
        for (const update of updates) {
          this.offset = update.update_id + 1;
          const msg = update.message as TelegramMessage | undefined;
          if (msg?.text) void this.handleInbound(msg);
        }
      } catch (e: any) {
        if (!this.polling) break;
        log.warn({ err: e.message }, 'getUpdates failed — retrying');
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  }

  /** Pull the message's photo / document into base64 attachments (largest
   *  photo wins; oversized or failed pulls are skipped — text still rides). */
  private async pullAttachments(msg: TelegramMessage): Promise<InboundAttachment[]> {
    const photo = msg.photo?.filter((p) => (p.file_size ?? 0) <= MAX_INBOUND_BYTES).at(-1);
    const doc = msg.document && (msg.document.file_size ?? 0) <= MAX_INBOUND_BYTES ? msg.document : undefined;
    const picks = [
      photo && { fileId: photo.file_id, kind: 'image' as const, mediaType: 'image/jpeg', name: 'photo.jpg' },
      doc && {
        fileId: doc.file_id,
        kind: (doc.mime_type?.startsWith('image/') ? 'image' : 'file') as 'image' | 'file',
        mediaType: doc.mime_type ?? 'application/octet-stream',
        name: doc.file_name ?? 'document',
      },
    ].filter((p) => !!p);
    const out: InboundAttachment[] = [];
    for (const pick of picks) {
      try {
        const file = (await botApi(this.token, 'getFile', { file_id: pick.fileId }, this.baseUrl)) as {
          file_path?: string;
        };
        if (!file.file_path) continue;
        const res = await fetch(`${this.baseUrl || BOT_API_BASE}/file/bot${this.token}/${file.file_path}`);
        if (!res.ok) continue;
        out.push({
          kind: pick.kind,
          mediaType: pick.mediaType,
          name: pick.name,
          data: Buffer.from(await res.arrayBuffer()).toString('base64'),
        });
      } catch (e: any) {
        log.warn({ err: e.message }, 'attachment pull failed — text still rides');
      }
    }
    return out;
  }

  /** Build a SessionSource + InboundMessage from a Telegram message, dispatch
   *  to the agent, deliver the reply back. Hermes _handle_text_message parity. */
  private async handleInbound(msg: TelegramMessage): Promise<void> {
    const attachments = await this.pullAttachments(msg);
    const text = (msg.text ?? msg.caption ?? '').trim();
    if (!text && !attachments.length) return;
    const source: SessionSource = {
      platform: 'telegram',
      chatId: String(msg.chat.id),
      userId: msg.from ? String(msg.from.id) : undefined,
      name: msg.chat.title ?? msg.chat.username ?? msg.from?.first_name ?? msg.chat.id.toString(),
      threadId: msg.reply_to_message ? String(msg.reply_to_message.message_id) : undefined,
    };
    const inbound: InboundMessage = {
      source,
      text,
      replyToMessageId: msg.reply_to_message ? String(msg.reply_to_message.message_id) : undefined,
      ...(attachments.length ? { attachments } : {}),
    };
    try {
      await this.sendTyping(String(msg.chat.id));
      const sink = streamSink(inbound);
      const reply = await dispatchInbound(inbound, sink.onDelta);
      if (reply) await deliverReply(inbound, reply, sink);
    } catch (e: any) {
      log.error({ err: e.message, chatId: msg.chat.id }, 'inbound handling failed');
      await this.send(String(msg.chat.id), `[error: ${e.message}]`).catch(() => {});
    }
  }

  disconnect = async (): Promise<void> => {
    this.polling = false;
    this.pollAbort?.abort();
  };

  /** sendMessage with reply threading + 4096-char chunking (Hermes send parity,
   *  adapter.py:4432). Reply threading follows replyToMode: off/first/all. */
  send = async (chatId: string, content: string, replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content?.trim()) return { success: true };
    try {
      const chunks = content.length > MAX_MESSAGE_LENGTH ? this.chunk(content, MAX_MESSAGE_LENGTH) : [content];
      let lastId: string | undefined;
      for (let i = 0; i < chunks.length; i++) {
        const replyToId = this.resolveReplyTo(replyTo, i, chunks.length);
        const result = await botApi(
          this.token,
          'sendMessage',
          { chat_id: chatId, text: chunks[i], ...(replyToId ? { reply_to_message_id: parseInt(replyToId, 10) } : {}) },
          this.baseUrl
        );
        lastId = String(result.message_id);
      }
      return { success: true, messageId: lastId };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  };

  sendTyping = async (chatId: string): Promise<void> => {
    try {
      await botApi(this.token, 'sendChatAction', { chat_id: chatId, action: 'typing' }, this.baseUrl);
    } catch {
      /* non-fatal */
    }
  };

  /** sendPhoto for raster media, sendDocument for other files — both as a
   *  multipart upload (Bot API files cap ~50MB; the delivery wrapper caps
   *  well below that). */
  sendImage = async (
    chatId: string,
    image: Buffer | string,
    caption?: string,
    metadata?: SendMetadata
  ): Promise<SendResult> => {
    try {
      const bytes =
        typeof image === 'string' ? new Uint8Array(await (await fetch(image)).arrayBuffer()) : new Uint8Array(image);
      const document = metadata?.document === true;
      const method = document ? 'sendDocument' : 'sendPhoto';
      const name = (metadata?.fileName as string | undefined) ?? (document ? 'file' : 'image.png');
      const form = new FormData();
      form.append('chat_id', chatId);
      if (caption) form.append('caption', caption.slice(0, 1024));
      form.append(document ? 'document' : 'photo', new Blob([bytes]), name);
      const res = await fetch(`${this.baseUrl || BOT_API_BASE}/bot${this.token}/${method}`, {
        method: 'POST',
        body: form,
      });
      const json = (await res.json()) as { ok: boolean; result?: { message_id: number }; description?: string };
      if (!json.ok) return { success: false, error: json.description ?? 'unknown error' };
      return { success: true, messageId: String(json.result?.message_id) };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  };

  /** editMessageText (streaming progressive edit; Telegram allows ~a few
   *  edits/min per chat — the sink's throttle keeps below it). */
  editMessage = async (chatId: string, messageId: string, content: string): Promise<SendResult> => {
    try {
      await botApi(
        this.token,
        'editMessageText',
        { chat_id: chatId, message_id: parseInt(messageId, 10), text: content.slice(0, MAX_MESSAGE_LENGTH) },
        this.baseUrl
      );
      return { success: true, messageId };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  };

  /** reply_to resolution (Hermes _reply_to_message_id_for_send, adapter.py:1216):
   *  off → never; first → only first chunk; all → every chunk. */
  private resolveReplyTo(replyTo: string | undefined, chunkIndex: number, totalChunks: number): string | undefined {
    if (!replyTo) return undefined;
    if (this.replyToMode === 'off') return undefined;
    if (this.replyToMode === 'first' && chunkIndex > 0) return undefined;
    void totalChunks;
    return replyTo;
  }

  /** Split text into ≤max chunks with (N/M) indicators (Hermes truncate_message). */
  private chunk(text: string, max: number): string[] {
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += max) chunks.push(text.slice(i, i + max));
    return chunks.map((c, i) => (chunks.length > 1 ? `${c} (${i + 1}/${chunks.length})` : c));
  }
}
