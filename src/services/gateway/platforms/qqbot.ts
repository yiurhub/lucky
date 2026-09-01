/** QQ Bot platform adapter - Hermes `gateway/platforms/qqbot/adapter.py`
 *  `QQAdapter` core-behavior port. Uses OAuth (getAppAccessToken) -> WebSocket
 *  Gateway (same op-code protocol as Discord: HELLO/IDENTIFY/heartbeat) for
 *  inbound + REST API (`api.sgroup.qq.com`) for outbound. Auth header is
 *  `QQBot {access_token}` (not `Bearer`).
 *
 *  Intents (adapter.py:775): C2C_GROUP_AT_MESSAGES(1<<25) |
 *  PUBLIC_GUILD_MESSAGES(1<<30) | DIRECT_MESSAGE(1<<12) | INTERACTION(1<<26).
 *
 *  Config: extra.app_id (or QQ_APP_ID env) + extra.client_secret (or
 *  QQ_CLIENT_SECRET env).
 *
 *  Advanced Hermes features (keyboards, chunked media upload, onboard flow,
 *  crypto, guild management, rich embeds) are follow-ups. */
import WebSocket from 'ws';
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js';
import type { PlatformConfig, SendResult, InboundMessage, SessionSource } from '../types.js';
import { dispatchInbound } from '../index.js';
import logger from '@/utils/logger.js';

const log = logger('gateway:qqbot');
const REST_BASE = 'https://api.sgroup.qq.com';
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';
const INTENTS = (1 << 25) | (1 << 30) | (1 << 12) | (1 << 26);
const MAX_CONTENT_LENGTH = 2000;

/** Per-chat routing: c2c (DM) -> /v2/users/{openid}/messages; group -> /channels/{id}/messages. */
interface ChatRoute {
  type: 'c2c' | 'group';
  id: string;
}

export class QQBotAdapter implements BasePlatformAdapter {
  readonly platform = 'qqbot';
  readonly displayName = 'QQ Bot';
  private appId!: string;
  private clientSecret!: string;
  private accessToken: string | null = null;
  private tokenExpiresAt = 0;
  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private seq: number | null = null;
  private connected = false;
  private chatRoutes = new Map<string, ChatRoute>();

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    this.appId = (opts.config.extra.app_id as string) || process.env.QQ_APP_ID || '';
    this.clientSecret = (opts.config.extra.client_secret as string) || process.env.QQ_CLIENT_SECRET || '';
    if (!this.appId || !this.clientSecret) {
      log.error('app_id/client_secret not configured');
      return false;
    }
    // 1. Get access_token (OAuth).
    const ok = await this.refreshToken();
    if (!ok) return false;
    // 2. Get WebSocket gateway URL.
    let gatewayUrl: string;
    try {
      const res = await fetch(`${REST_BASE}/gateway/bot`, { headers: { Authorization: `QQBot ${this.accessToken}` } });
      const json = (await res.json()) as { url?: string };
      if (!json.url) {
        log.error('no gateway URL');
        return false;
      }
      gatewayUrl = json.url;
    } catch (e: any) {
      log.error({ err: e.message }, 'gateway URL fetch failed');
      return false;
    }
    // 3. Open WebSocket.
    return new Promise<boolean>((resolve) => {
      let resolved = false;
      const done = (ok: boolean) => {
        if (!resolved) {
          resolved = true;
          resolve(ok);
        }
      };
      try {
        this.ws = new WebSocket(gatewayUrl);
        this.ws.on('open', () => log.info('gateway ws open'));
        this.ws.on('message', (data: WebSocket.RawData) => {
          try {
            void this.onGatewayMessage(JSON.parse(data.toString()), done);
          } catch (e: any) {
            log.warn({ err: e.message }, 'ws parse failed');
          }
        });
        this.ws.on('close', (code: number) => {
          log.info({ code }, 'ws closed');
          this.cleanup();
        });
        this.ws.on('error', (err: Error) => {
          log.error({ err: err.message }, 'ws error');
          done(false);
        });
        setTimeout(() => done(this.connected), 15_000);
      } catch (e: any) {
        done(false);
      }
    });
  };

  /** OAuth: POST getAppAccessToken {appId, clientSecret} -> access_token (adapter.py:426). */
  private async refreshToken(): Promise<boolean> {
    try {
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: this.appId, clientSecret: this.clientSecret }),
      });
      const json = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!json.access_token) {
        log.error('no access_token in response');
        return false;
      }
      this.accessToken = json.access_token;
      this.tokenExpiresAt = Date.now() + (json.expires_in ?? 7200) * 1000;
      return true;
    } catch (e: any) {
      log.error({ err: e.message }, 'token fetch error');
      return false;
    }
  }

  /** Gateway message: HELLO -> IDENTIFY, DISPATCH -> events, heartbeat (same as Discord). */
  private async onGatewayMessage(
    payload: { op: number; t?: string; s?: number; d?: any },
    done: (ok: boolean) => void
  ): Promise<void> {
    if (payload.s != null) this.seq = payload.s;
    switch (payload.op) {
      case 10: {
        // HELLO
        const interval = payload.d?.heartbeat_interval ?? 41250;
        this.heartbeatTimer = setInterval(() => this.sendGateway({ op: 1, d: this.seq }), interval);
        this.heartbeatTimer.unref?.();
        // Token refresh before IDENTIFY if close to expiry.
        if (Date.now() > this.tokenExpiresAt - 60_000) await this.refreshToken();
        this.sendGateway({
          op: 2,
          d: {
            token: `QQBot ${this.accessToken}`,
            intents: INTENTS,
            properties: { os: process.platform, browser: 'lucky', device: 'lucky' },
            shard: [0, 1],
          },
        });
        break;
      }
      case 0: // DISPATCH
        if (payload.t === 'READY') {
          log.info({ user: payload.d?.user?.username }, 'connected');
          this.connected = true;
          done(true);
        } else if (
          payload.t === 'C2C_MESSAGE_CREATE' ||
          payload.t === 'GROUP_AT_MESSAGE_CREATE' ||
          payload.t === 'DIRECT_MESSAGE_CREATE' ||
          payload.t === 'AT_MESSAGE_CREATE'
        ) {
          void this.handleInbound(payload.t!, payload.d);
        }
        break;
      case 11:
        break; // HEARTBEAT_ACK
      case 1:
        this.sendGateway({ op: 1, d: this.seq });
        break; // server-requested heartbeat
    }
  }

  /** Parse an inbound QQ event -> InboundMessage (adapter.py:961 _on_message parity). */
  private async handleInbound(eventType: string, d: any): Promise<void> {
    const isC2C = eventType === 'C2C_MESSAGE_CREATE' || eventType === 'DIRECT_MESSAGE_CREATE';
    const chatId = isC2C ? (d.author?.id ?? d.user_openid) : (d.channel_id ?? d.group_openid);
    const text = d.content ?? '';
    if (!chatId || !text?.trim()) return;
    // Cache the route (c2c vs group) so send() knows the endpoint.
    this.chatRoutes.set(String(chatId), { type: isC2C ? 'c2c' : 'group', id: String(chatId) });
    const source: SessionSource = {
      platform: 'qqbot',
      chatId: String(chatId),
      userId: d.author?.id ?? d.user_openid,
      name: d.author?.username ?? String(chatId),
    };
    const inbound: InboundMessage = { source, text };
    try {
      const reply = await dispatchInbound(inbound);
      if (reply) await this.send(String(chatId), reply);
    } catch (e: any) {
      log.error({ err: e.message, chatId }, 'inbound handling failed');
    }
  }

  /** REST send: c2c -> POST /v2/users/{id}/messages; group -> POST /channels/{id}/messages (adapter.py:2472). */
  send = async (chatId: string, content: string, _replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content?.trim() || !this.accessToken)
      {return { success: !content?.trim(), error: !this.accessToken ? 'no token' : undefined };}
    const route = this.chatRoutes.get(chatId) ?? { type: 'group' as const, id: chatId };
    try {
      const path = route.type === 'c2c' ? `/v2/users/${route.id}/messages` : `/channels/${route.id}/messages`;
      const body =
        route.type === 'c2c'
          ? { content: content.slice(0, MAX_CONTENT_LENGTH), msg_type: 0 }
          : { content: content.slice(0, MAX_CONTENT_LENGTH) };
      const res = await fetch(`${REST_BASE}${path}`, {
        method: 'POST',
        headers: { Authorization: `QQBot ${this.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.text();
        return { success: false, error: `QQ ${res.status}: ${err.slice(0, 200)}` };
      }
      const json = (await res.json()) as { id?: string };
      return { success: true, messageId: json.id };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  };

  private sendGateway(payload: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload));
  }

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
}
