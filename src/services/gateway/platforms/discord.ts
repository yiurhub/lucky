/** Discord platform adapter — Hermes `plugins/platforms/discord/adapter.py`
 *  `DiscordAdapter` core-behavior port. Uses the Discord Gateway WebSocket
 *  (raw, via the `ws` package — no discord.js dependency) for real-time events
 *  + the REST API for sending. This is the closest to the wire, matching the
 *  Hermes adapter's discord.py-backed behavior without an abstraction layer.
 *
 *  Core behaviors ported (Hermes adapter.py):
 *    - connect: Gateway WebSocket → IDENTIFY (token + intents) → READY
 *    - heartbeat loop (interval from HELLO op=10)
 *    - inbound: MESSAGE_CREATE → InboundMessage → gateway dispatchInbound
 *    - send: POST /channels/{id}/messages (REST)
 *    - sendTyping: POST /channels/{id}/typing
 *    - disconnect: close the Gateway WebSocket
 *
 *  Advanced Hermes features (voice channels, forum threads, allowed roles,
 *  recovery store, allowed-mentions, embeds) are documented follow-ups. */
import WebSocket from 'ws';
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js';
import type { PlatformConfig, SendResult, InboundMessage, SessionSource } from '../types.js';
import { dispatchInbound } from '../index.js';
import logger from '@/utils/logger.js';

const log = logger('gateway:discord');
const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const REST_BASE = 'https://discord.com/api/v10';
/** Gateway intents: GUILD_MESSAGES (1<<9) + MESSAGE_CONTENT (1<<15) +
 *  DIRECT_MESSAGES (1<<12). Hermes adapter.py parity. */
const INTENTS = (1 << 9) | (1 << 15) | (1 << 12);
const MAX_CONTENT_LENGTH = 2000;

interface DiscordMessage {
  id: string;
  channel_id: string;
  author: { id: string; username: string; bot?: boolean };
  content: string;
  guild_id?: string;
  referenced_message?: { id: string };
}

export class DiscordAdapter implements BasePlatformAdapter {
  readonly platform = 'discord';
  readonly displayName = 'Discord';
  private token!: string;
  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private seq: number | null = null;
  private connected = false;

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    const token = opts.config.token;
    if (!token) {
      log.error('no bot token configured');
      return false;
    }
    this.token = token;
    return new Promise<boolean>((resolve) => {
      let resolved = false;
      const done = (ok: boolean): void => {
        if (!resolved) {
          resolved = true;
          resolve(ok);
        }
      };
      try {
        this.ws = new WebSocket(GATEWAY_URL);
        this.ws.on('open', () => log.info('gateway ws open'));
        this.ws.on('message', (data: WebSocket.RawData) => {
          try {
            void this.onGatewayMessage(JSON.parse(data.toString()), done);
          } catch (e: any) {
            log.warn({ err: e.message }, 'gateway message parse failed');
          }
        });
        this.ws.on('close', (code: number) => {
          log.info({ code }, 'gateway ws closed');
          this.cleanup();
        });
        this.ws.on('error', (err: Error) => {
          log.error({ err: err.message }, 'gateway ws error');
          done(false);
        });
        // Timeout: if READY doesn't arrive in 15s, fail.
        setTimeout(() => done(this.connected), 15_000);
      } catch (e: any) {
        log.error({ err: e.message }, 'connect failed');
        done(false);
      }
    });
  };

  /** Process one Gateway payload (op + t + d). Handles HELLO, DISPATCH,
   *  HEARTBEAT_ACK, and the IDENTIFY/READY handshake. */
  private async onGatewayMessage(
    payload: { op: number; t?: string; s?: number; d?: any },
    done: (ok: boolean) => void
  ): Promise<void> {
    if (payload.s != null) this.seq = payload.s;
    switch (payload.op) {
      case 10: {
        // HELLO → start heartbeat + identify
        const interval = payload.d?.heartbeat_interval ?? 41250;
        this.startHeartbeat(interval);
        this.sendGateway({
          op: 2,
          d: {
            token: this.token,
            intents: INTENTS,
            properties: { os: process.platform, browser: 'lucky', device: 'lucky' },
          },
        });
        break;
      }
      case 0: // DISPATCH
        if (payload.t === 'READY') {
          log.info({ user: payload.d?.user?.username }, 'connected');
          this.connected = true;
          done(true);
        } else if (payload.t === 'MESSAGE_CREATE') {
          void this.handleInbound(payload.d as DiscordMessage);
        }
        break;
      case 11:
        break; // HEARTBEAT_ACK — heartbeat is alive
      case 1:
        this.sendGateway({ op: 1, d: this.seq });
        break; // server-requested heartbeat
    }
  }

  private startHeartbeat(intervalMs: number): void {
    this.heartbeatTimer = setInterval(() => this.sendGateway({ op: 1, d: this.seq }), intervalMs);
    this.heartbeatTimer.unref?.();
  }

  private sendGateway(payload: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload));
  }

  /** MESSAGE_CREATE → InboundMessage → agent. Hermes _on_message parity. */
  private async handleInbound(msg: DiscordMessage): Promise<void> {
    if (msg.author.bot) return; // ignore bot messages (self-loop prevention)
    if (!msg.content?.trim()) return;
    const source: SessionSource = {
      platform: 'discord',
      chatId: msg.channel_id,
      userId: msg.author.id,
      name: msg.author.username,
      threadId: msg.referenced_message?.id,
    };
    const inbound: InboundMessage = { source, text: msg.content, replyToMessageId: msg.referenced_message?.id };
    try {
      await this.sendTyping(msg.channel_id);
      const reply = await dispatchInbound(inbound);
      if (reply) await this.send(msg.channel_id, reply);
    } catch (e: any) {
      log.error({ err: e.message, channelId: msg.channel_id }, 'inbound handling failed');
      await this.send(msg.channel_id, `[error: ${e.message}]`).catch(() => {});
    }
  }

  /** REST: POST /channels/{id}/messages (Hermes adapter.py:3026 send parity).
   *  Discord caps content at 2000 chars; splits into chunks. */
  send = async (chatId: string, content: string, _replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content?.trim()) return { success: true };
    try {
      const chunks = content.length > MAX_CONTENT_LENGTH ? this.chunk(content, MAX_CONTENT_LENGTH) : [content];
      let lastId: string | undefined;
      for (const chunk of chunks) {
        const res = await fetch(`${REST_BASE}/channels/${chatId}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bot ${this.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: chunk }),
        });
        if (!res.ok) {
          const body = await res.text();
          return { success: false, error: `Discord ${res.status}: ${body.slice(0, 200)}` };
        }
        const json = (await res.json()) as { id: string };
        lastId = json.id;
      }
      return { success: true, messageId: lastId };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  };

  /** REST: POST /channels/{id}/typing (adapter.py:5147 send_typing parity). */
  sendTyping = async (chatId: string): Promise<void> => {
    try {
      await fetch(`${REST_BASE}/channels/${chatId}/typing`, {
        method: 'POST',
        headers: { Authorization: `Bot ${this.token}` },
      });
    } catch {
      /* non-fatal */
    }
  };

  disconnect = async (): Promise<void> => {
    this.cleanup();
  };

  private cleanup(): void {
    this.connected = false;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
  }

  /** Split text into ≤max chunks (Discord 2000-char cap). */
  private chunk(text: string, max: number): string[] {
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += max) chunks.push(text.slice(i, i + max));
    return chunks;
  }
}
