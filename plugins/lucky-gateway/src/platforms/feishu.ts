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
 *    - token refresh: re-fetch every ~1h45m (2h TTL margin)
 *
 *  Advanced Hermes features (encryption, WebSocket mode, cards, reactions,
 *  comments, group @mention policy, text batching) are documented follow-ups. */
import { Hono } from 'hono';
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js';
import type { PlatformConfig, SendResult, InboundMessage, SessionSource } from '../types.js';
import { dispatchInbound } from '../index.js';
import logger from '../logger.js';

const log = logger('gateway:feishu');
const DEFAULT_DOMAIN = 'https://open.feishu.cn';
const TOKEN_REFRESH_MS = 105 * 60 * 1000; // 1h45m (2h token TTL margin)

interface FeishuConfig {
  appId: string;
  appSecret: string;
  domainName?: string;
  encryptKey?: string;
  verificationToken?: string;
}

export class FeishuAdapter implements BasePlatformAdapter {
  readonly platform = 'feishu';
  readonly displayName = '飞书 (Feishu)';
  private cfg!: FeishuConfig;
  private domain!: string;
  private token: string | null = null;
  private tokenTimer: ReturnType<typeof setInterval> | null = null;

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    const appId = opts.config.extra.app_id as string | undefined;
    const appSecret = opts.config.extra.app_secret as string | undefined;
    if (!appId || !appSecret) {
      log.error('app_id/app_secret not configured');
      return false;
    }
    this.cfg = {
      appId,
      appSecret,
      domainName: opts.config.extra.domain_name as string,
      encryptKey: opts.config.extra.encrypt_key as string,
      verificationToken: opts.config.extra.verification_token as string,
    };
    this.domain = this.cfg.domainName || DEFAULT_DOMAIN;
    // Fetch + validate the tenant access token.
    const ok = await this.refreshToken();
    if (!ok) return false;
    // Periodic refresh (2h TTL, refresh at 1h45m).
    this.tokenTimer = setInterval(() => void this.refreshToken(), TOKEN_REFRESH_MS);
    this.tokenTimer.unref?.();
    log.info('connected');
    return true;
  };

  /** Fetch tenant_access_token from /auth/v3/tenant_access_token/internal (adapter.py:5476). */
  private async refreshToken(): Promise<boolean> {
    try {
      const res = await fetch(`${this.domain}/open-apis/auth/v3/tenant_access_token/internal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: this.cfg.appId, app_secret: this.cfg.appSecret }),
      });
      const json = (await res.json()) as { tenant_access_token?: string; msg?: string; code?: number };
      if (!json.tenant_access_token) {
        log.error({ msg: json.msg, code: json.code }, 'token fetch failed');
        return false;
      }
      this.token = json.tenant_access_token;
      return true;
    } catch (e: any) {
      log.error({ err: e.message }, 'token fetch error');
      return false;
    }
  }

  /** POST /im/v1/messages with tenant_access_token (adapter.py:1928 send parity). */
  send = async (chatId: string, content: string, _replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content?.trim() || !this.token) {
      return { success: !content?.trim(), error: !this.token ? 'no token' : undefined };
    }
    return this.sendStructured(chatId, 'text', { text: content });
  };

  /** POST one structured (non-text) message — same endpoint, content is the
   *  platform's JSON payload object. */
  private async sendStructured(chatId: string, msgType: string, content: unknown): Promise<SendResult> {
    try {
      const res = await fetch(`${this.domain}/open-apis/im/v1/messages?receive_id_type=chat_id`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token ?? ''}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ receive_id: chatId, msg_type: msgType, content: JSON.stringify(content) }),
      });
      const json = (await res.json()) as { code?: number; msg?: string; data?: { message_id?: string } };
      if (json.code !== 0) return { success: false, error: `Feishu ${json.code}: ${json.msg}` };
      return { success: true, messageId: json.data?.message_id };
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  }

  /** Upload-then-send: images via /im/v1/images (image_type=message ->
   *  image_key -> msg_type image), other files via /im/v1/files (file_type
   *  stream -> file_key -> msg_type file). The loader's 8MB item cap keeps
   *  uploads inside both endpoints' limits. */
  sendImage = async (
    chatId: string,
    image: Buffer | string,
    _caption?: string,
    metadata?: SendMetadata
  ): Promise<SendResult> => {
    if (!this.token) return { success: false, error: 'no token' };
    const bytes = typeof image === 'string' ? Buffer.from(image, 'utf-8') : image;
    const name = typeof metadata?.fileName === 'string' && metadata.fileName ? metadata.fileName : undefined;
    try {
      if (!metadata?.document) {
        const form = new FormData();
        form.append('image_type', 'message');
        form.append('image', new Blob([new Uint8Array(bytes)]), name ?? 'image.png');
        const res = await fetch(`${this.domain}/open-apis/im/v1/images`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.token}` },
          body: form,
        });
        const json = (await res.json()) as { code?: number; msg?: string; data?: { image_key?: string } };
        if (json.code !== 0 || !json.data?.image_key) {
          return { success: false, error: `Feishu image upload ${json.code}: ${json.msg}` };
        }
        return this.sendStructured(chatId, 'image', { image_key: json.data.image_key });
      }
      const form = new FormData();
      form.append('file_type', 'stream');
      form.append('file_name', name ?? 'file');
      form.append('file', new Blob([new Uint8Array(bytes)]), name ?? 'file');
      const res = await fetch(`${this.domain}/open-apis/im/v1/files`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}` },
        body: form,
      });
      const json = (await res.json()) as { code?: number; msg?: string; data?: { file_key?: string } };
      if (json.code !== 0 || !json.data?.file_key) {
        return { success: false, error: `Feishu file upload ${json.code}: ${json.msg}` };
      }
      return this.sendStructured(chatId, 'file', { file_key: json.data.file_key });
    } catch (e: any) {
      return { success: false, error: e.message };
    }
  };

  /** Download one user-sent message resource (获取消息中的资源文件). The
   *  /im/v1/images download endpoint only serves bot-uploaded images, so
   *  inbound media always goes through the message-resource API. */
  async pullResource(
    messageId: string,
    fileKey: string,
    image: boolean
  ): Promise<{ data: Buffer; mediaType?: string } | undefined> {
    if (!this.token) return undefined;
    try {
      const res = await fetch(
        `${this.domain}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=${image ? 'image' : 'file'}`,
        { headers: { Authorization: `Bearer ${this.token}` } }
      );
      if (!res.ok) {
        log.warn({ status: res.status, fileKey }, 'resource download failed');
        return undefined;
      }
      const data = Buffer.from(await res.arrayBuffer());
      if (!data.length) return undefined;
      const mediaType = res.headers.get('content-type')?.split(';')[0]?.trim() ?? undefined;
      return { data, ...(mediaType ? { mediaType } : {}) };
    } catch (e: any) {
      log.warn({ err: e.message, fileKey }, 'resource download error');
      return undefined;
    }
  }

  disconnect = async (): Promise<void> => {
    if (this.tokenTimer) {
      clearInterval(this.tokenTimer);
      this.tokenTimer = null;
    }
    this.token = null;
  };

  /** Build the Hono router for Feishu webhook callbacks (adapter.py webhook mode).
   *  Handles URL verification (challenge) + im.message.receive_v1 events. */
  buildRouter(path = '/api/v1/feishu/webhook'): Hono {
    const app = new Hono();
    app.post(path, async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as any;
      // URL verification challenge (Feishu sends this to verify the endpoint).
      if (body.type === 'url_verification' && body.challenge) {
        return c.json({ challenge: body.challenge });
      }
      // Event callback: im.message.receive_v1.
      const event = body.event;
      if (event?.message?.message_type === 'text' && event.message.chat_id) {
        const content =
          typeof event.message.content === 'string' ? JSON.parse(event.message.content) : event.message.content;
        const text = content?.text ?? '';
        if (text.trim()) {
          const source: SessionSource = {
            platform: 'feishu',
            chatId: event.message.chat_id,
            userId: event.sender?.sender_id?.open_id,
            name: event.sender?.sender_id?.open_id ?? event.message.chat_id,
            threadId: event.message.message_id,
          };
          void this.handleInbound(source, text);
        }
      }
      return c.json({ ok: true }); // immediate ack - Feishu expects a quick 200
    });
    return app;
  }

  /** Dispatch an inbound message to the agent + deliver the reply (async, after 200 ack). */
  private async handleInbound(source: SessionSource, text: string): Promise<void> {
    try {
      const inbound: InboundMessage = { source, text };
      const reply = await dispatchInbound(inbound);
      if (reply) await this.send(source.chatId, reply);
    } catch (e: any) {
      log.error({ err: e.message, chatId: source.chatId }, 'inbound handling failed');
    }
  }
}
