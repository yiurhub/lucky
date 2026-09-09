/**
 * Lucky-gateway plugin — owns the messaging gateway (Hermes gateway/
 * parity) on the dsh side. The engine (platform registry + adapters +
 * inbound dispatch + delivery) lives here; the plugin applies it when the
 * gateway config exists, and publishes the `luckyGateway` ctx service the
 * backend API routes read (visualization data: status / connections /
 * stats / config / logs) plus webhook + feishu inbound handlers.
 *
 * One broken platform never blocks the others: each connect runs in its
 * own try/catch and lands in `status` so the gateway stays partially up.
 */

import type { Context } from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import type { Context as HonoContext } from 'hono';
import z from '@deepseek-ai/schemastery';
import type { BasePlatformAdapter, PlatformAdapterFactory } from './base-adapter.js';
import { loadGatewayConfig, saveGatewayConfig, gatewayConfigExists } from './config.js';
import type {
  DeliveryTarget,
  PlatformConfig,
  SendResult,
  InboundMessage,
  InboundAttachment,
  SessionSource,
} from './types.js';
import logger, { gatewayLogs, type GatewayLogEntry } from './logger.js';
import { buildWebhookRouter } from './platforms/webhook.js';
import { createStreamedReply, type StreamedReply } from './streaming.js';
import {
  describeAttachments,
  extractOutboundMedia,
  imageTurnInputs,
  loadOutboundMedia,
  MAX_MEDIA_BYTES,
} from './media.js';

const log = logger('gateway');

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-gateway';

/** Plugin configuration schema (no options — ~/.lucky/gateway.json drives it). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Registered adapter factories by platform name (telegram, discord, …). */
const factories = new Map<string, PlatformAdapterFactory>();
/** Live adapters by platform name (only connected ones). */
const adapters = new Map<string, BasePlatformAdapter>();
/** Per-platform connect status (connected / error). */
const status = new Map<string, { state: 'connected' | 'error' | 'disabled'; error?: string }>();
/** Per-platform message counters since boot (visualization stats). */
const metrics = new Map<string, { inbound: number; outbound: number; failed: number }>();
const bumpMetric = (platform: string, key: 'inbound' | 'outbound' | 'failed'): void => {
  let m = metrics.get(platform);
  if (!m) {
    m = { inbound: 0, outbound: 0, failed: 0 };
    metrics.set(platform, m);
  }
  m[key] += 1;
};

/** Inbound-message dispatcher — apply() registers the real callback below:
 *  an inbound platform message drives an agent turn through the lucky
 *  backend's `luckyAgentBridge` (the same turn seam the chat route uses),
 *  and the reply goes back to the source platform via deliverReply. The
 *  callback's `onDelta` receives the turn's streaming content deltas (the
 *  adapter feeds them to its streamSink for progressive-edit platforms). */
type GatewayCallback = (msg: InboundMessage, onDelta?: (delta: string) => void) => Promise<string>;
let onInbound: GatewayCallback | null = null;
export function setGatewayCallback(fn: GatewayCallback): void {
  onInbound = fn;
}

/** Stable session id per platform chat — one session per channel
 *  conversation (the SessionResetPolicy daily/idle window operates within
 *  it); sanitized for the lucky session store's on-disk layout. */
function sessionIdOf(source: SessionSource): string {
  const safe = (s: string): string =>
    String(s)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 64);
  return `gw-${safe(source.platform)}-${safe(source.chatId)}`;
}

/** Dispatch an inbound message to the agent (called by platform adapters). */
export async function dispatchInbound(msg: InboundMessage, onDelta?: (delta: string) => void): Promise<string> {
  bumpMetric(String(msg.source.platform), 'inbound');
  log.info({ chatId: msg.source.chatId }, `inbound ${String(msg.source.platform)}: ${msg.text.slice(0, 120)}`);
  if (!onInbound) return '(gateway not wired — no callback)';
  return onInbound(msg, onDelta);
}

/** Register an adapter factory for a platform. Platform modules call this at
 *  import time so `initGateway` can discover them. */
export function registerPlatform(name: string, factory: PlatformAdapterFactory): void {
  factories.set(name, factory);
}

/** Wrap an adapter's outbound delivery methods so every send — including the
 *  adapters' own reply-to-origin sends that never pass through deliver() —
 *  bumps the platform's outbound/failed counters and lands a delivery log.
 *  Typing indicators, streaming progressive edits of an already-counted
 *  message, and WS management frames stay uncounted. */
function instrumentOutbound(adapter: BasePlatformAdapter): void {
  const send = adapter.send.bind(adapter);
  adapter.send = async (chatId, content, replyTo, metadata) => {
    const result = await send(chatId, content, replyTo, metadata);
    bumpMetric(adapter.platform, result.success ? 'outbound' : 'failed');
    log[result.success ? 'info' : 'warn'](
      { platform: adapter.platform, chatId, ok: result.success, ...(result.error ? { err: result.error } : {}) },
      'outbound'
    );
    return result;
  };
  const sendImage = adapter.sendImage?.bind(adapter);
  if (adapter.sendImage && sendImage) {
    adapter.sendImage = async (chatId, image, caption, metadata) => {
      const result = await sendImage(chatId, image, caption, metadata);
      bumpMetric(adapter.platform, result.success ? 'outbound' : 'failed');
      return result;
    };
  }
}

/** Connect a single platform by config; never throws. */
async function connectPlatform(name: string, config: PlatformConfig): Promise<void> {
  if (!config.enabled) {
    status.set(name, { state: 'disabled' });
    return;
  }
  const factory = factories.get(name);
  if (!factory) {
    status.set(name, { state: 'error', error: `no adapter registered for "${name}"` });
    return;
  }
  const adapter = factory(config);
  instrumentOutbound(adapter);
  try {
    const ok = await adapter.connect({ config, isReconnect: false });
    if (ok) {
      adapters.set(name, adapter);
      status.set(name, { state: 'connected' });
      log.info(`connected ${name}`);
    } else {
      status.set(name, { state: 'error', error: 'connect returned false' });
    }
  } catch (e: any) {
    status.set(name, { state: 'error', error: e?.message ?? String(e) });
    log.error({ err: e?.message ?? String(e) }, `connect ${name} failed`);
  }
}

/** Load the gateway config and connect every enabled platform (plugin hook).
 *  No-op when no config exists or no platforms are enabled. */
export async function initGateway(): Promise<void> {
  await registerBundledPlatforms();
  const cfg = await loadGatewayConfig();
  for (const [name, pcfg] of Object.entries(cfg.platforms)) {
    if (pcfg) await connectPlatform(name, pcfg);
  }
}

/** Register every bundled platform adapter (telegram, discord, …). Lazy-imported
 *  so a missing optional dependency never breaks the gateway core. */
async function registerBundledPlatforms(): Promise<void> {
  const bundles: Array<[string, Promise<{ new (): BasePlatformAdapter }>]> = [
    ['telegram', import('./platforms/telegram.js').then((m) => m.TelegramAdapter)],
    ['discord', import('./platforms/discord.js').then((m) => m.DiscordAdapter)],
    ['feishu', import('./platforms/feishu.js').then((m) => m.FeishuAdapter)],
    ['wecom', import('./platforms/wecom.js').then((m) => m.WeComAdapter)],
    ['dingtalk', import('./platforms/dingtalk.js').then((m) => m.DingTalkAdapter)],
    ['weixin', import('./platforms/weixin.js').then((m) => m.WeixinAdapter)],
    ['qqbot', import('./platforms/qqbot.js').then((m) => m.QQBotAdapter)],
  ];
  for (const [platform, adapterImport] of bundles) {
    try {
      const Adapter = await adapterImport;
      registerPlatform(platform, () => new Adapter());
    } catch (e: any) {
      log.debug({ err: e?.message }, `${platform} adapter load skipped`);
    }
  }
}

/** Disconnect every live adapter (shutdown / config reload). */
export async function shutdownGateway(): Promise<void> {
  await Promise.allSettled([...adapters.values()].map((a) => a.disconnect()));
  adapters.clear();
  for (const p of [...status.keys()]) status.delete(p);
  log.info('gateway stopped');
}

/** Route a delivery to the target platform's adapter (delivery.py DeliveryRouter).
 *  Metrics + the delivery log ride the instrumented adapter.send, so the
 *  adapters' own reply sends count through the same wrap — only the
 *  not-connected rejection is counted here (it never reaches a send). */
export async function deliver(target: DeliveryTarget, content: string, replyTo?: string): Promise<SendResult> {
  const adapter = adapters.get(String(target.platform));
  if (!adapter) {
    bumpMetric(String(target.platform), 'failed');
    return { success: false, error: `platform "${target.platform}" not connected` };
  }
  const chatId = target.chatId ?? getHomeChatId(String(target.platform));
  if (!chatId) return { success: false, error: `no chat id + no home channel for "${target.platform}"` };
  return adapter.send(chatId, content, replyTo);
}

/** Home-channel chat id for a platform (from the loaded config). Cached after
 *  init. `undefined` when none is set. */
const homeChatIds = new Map<string, string>();
export function setHomeChatId(platform: string, chatId: string): void {
  homeChatIds.set(platform, chatId);
}
export function getHomeChatId(platform: string): string | undefined {
  return homeChatIds.get(platform);
}

/** Progressive-edit sink for one inbound message's reply (streaming.ts). */
export function streamSink(msg: InboundMessage): StreamedReply {
  return createStreamedReply(String(msg.source.platform), String(msg.source.chatId), getAdapter);
}

/** The reply leg of an inbound exchange: force-close the streaming preview,
 *  deliver extracted media through the platform's media API, then send the
 *  text remainder. Media extraction runs only when the adapter can actually
 *  carry files (sendImage) so references are never stripped from the text of
 *  a platform that would drop them; an unloadable item keeps its source as
 *  text. An edit failure inside the sink degrades to the ordinary send. */
export async function deliverReply(msg: InboundMessage, reply: string, sink?: StreamedReply): Promise<void> {
  const adapter = adapters.get(String(msg.source.platform));
  if (!adapter) return;
  const chatId = String(msg.source.chatId);
  const extracted = adapter.sendImage ? extractOutboundMedia(reply) : { media: [], remainder: reply };
  const live = (await sink?.finalize(extracted.remainder)) ?? false;
  if (!live && extracted.remainder.trim()) await adapter.send(chatId, extracted.remainder, msg.replyToMessageId);
  for (const item of extracted.media) {
    const bytes = await loadOutboundMedia(item);
    const result = bytes
      ? await adapter
          .sendImage?.(chatId, bytes, undefined, {
            document: !item.isImage,
            fileName: item.source.split(/[\\/]/).pop(),
            source: item.source,
          })
          .catch(() => undefined)
      : undefined;
    // An unloadable or platform-rejected item keeps its reference as text so
    // a media failure never silently drops content.
    if (!result?.success) await adapter.send(chatId, item.source, msg.replyToMessageId).catch(() => undefined);
  }
}

/** Connected platform names (for SessionContext.connectedPlatforms). */
export function getConnectedPlatforms(): string[] {
  return [...adapters.keys()];
}

/** Get a connected adapter by platform name (for mounting webhook routes etc). */
export function getAdapter(name: string): BasePlatformAdapter | undefined {
  return adapters.get(name);
}

/** Snapshot of every platform's status (for the gateway dashboard / health). */
export function getGatewayStatus(): Array<{ platform: string; state: string; error?: string }> {
  return [...status.entries()].map(([platform, s]) => ({ platform, ...s }));
}

/** Recent in-memory log ring (visualization log viewer). */
export function getGatewayLogs(): GatewayLogEntry[] {
  return gatewayLogs();
}

/** Visualization snapshot for the gateway page. */
export interface GatewayStatusSnapshot {
  available: boolean;
  platforms: Array<{ platform: string; state: string; error?: string }>;
  connected: string[];
  metrics: Record<string, { inbound: number; outbound: number; failed: number }>;
  logs: GatewayLogEntry[];
}

function statusSnapshot(): GatewayStatusSnapshot {
  return {
    available: true,
    platforms: getGatewayStatus(),
    connected: getConnectedPlatforms(),
    metrics: Object.fromEntries(metrics),
    logs: gatewayLogs().slice(-100),
  };
}

/** Gateway ctx service — the backend API routes' access point. */
export class LuckyGatewayService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'luckyGateway');
  }

  status(): GatewayStatusSnapshot {
    return statusSnapshot();
  }

  logs(): GatewayLogEntry[] {
    return gatewayLogs().slice(-200);
  }

  async config(): Promise<unknown> {
    return loadGatewayConfig();
  }

  /** Persist the config and reconnect platforms to match it. */
  async updateConfig(cfg: unknown): Promise<void> {
    await saveGatewayConfig(cfg as never);
    await shutdownGateway();
    await initGateway();
  }

  /** Reconnect one platform (load config → connect just that entry). */
  async reconnect(platform: string): Promise<{ ok: boolean; error?: string }> {
    const adapter = adapters.get(platform);
    if (adapter) {
      await adapter.disconnect().catch(() => undefined);
      adapters.delete(platform);
    }
    const cfg = await loadGatewayConfig();
    const pcfg = cfg.platforms[platform];
    if (!pcfg) return { ok: false, error: `platform "${platform}" not configured` };
    await connectPlatform(platform, pcfg);
    const s = status.get(platform);
    return s?.state === 'connected' ? { ok: true } : { ok: false, error: s?.error ?? 'connect failed' };
  }

  /** Reset one gateway conversation: archive the session id (and any minted
   *  `-N` successors) through lucky's existing delete path — the live twin
   *  rides its disposer. The next inbound message resolves a fresh successor
   *  id, so the conversation restarts on a visible session while the old
   *  ones stay archived (dsh has no log-wipe seam; archive is its delete). */
  async resetSession(platform: string, chatId?: string): Promise<{ ok: boolean; error?: string }> {
    const id = chatId ?? getHomeChatId(platform);
    if (!id) return { ok: false, error: `no chat id + no home channel for "${platform}"` };
    try {
      const base = sessionIdOf({ platform, chatId: id });
      const { listSessions, deleteSession } = (await import('lucky/dist/services/session/config.js')) as {
        listSessions(): Promise<Array<{ id: string }>>;
        deleteSession(sid: string): Promise<boolean>;
      };
      const successors = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+$`);
      for (const row of await listSessions()) {
        if (row.id === base || successors.test(row.id)) await deleteSession(row.id);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error)?.message ?? String(e) };
    }
  }

  /** Full inbound round-trip: dispatch to the agent, deliver the reply to
   *  the origin chat (webhook/feishu adapter handleInbound parity). */
  async inbound(
    source: SessionSource,
    text: string,
    attachments?: InboundAttachment[]
  ): Promise<string | null> {
    const msg: InboundMessage = { source, text, ...(attachments?.length ? { attachments } : {}) };
    const reply = await dispatchInbound(msg);
    if (!reply) return null;
    await deliverReply(msg, reply, streamSink(msg));
    return reply;
  }

  /** Generic webhook POST handler — builds the configured webhook router and
   *  lets it match the incoming path (HMAC + prompt template + dispatch). */
  async handleWebhook(c: HonoContext): Promise<Response> {
    const router = await buildWebhookRouter();
    return router.fetch(c.req.raw, c.env);
  }

  /** Feishu callback handler: URL verification challenge always answers;
   *  text/image/file messages dispatch inbound fire-and-forget (immediate
   *  200 ack). Media bytes ride the message-resource API (image/file key). */
  async handleFeishu(c: HonoContext): Promise<Response> {
    const body = (await c.req.json().catch(() => ({}))) as {
      type?: string;
      challenge?: string;
      event?: {
        message?: {
          message_type?: string;
          chat_id?: string;
          message_id?: string;
          content?: string | { text?: string; image_key?: string; file_key?: string };
        };
        sender?: { sender_id?: { open_id?: string } };
      };
    };
    if (body.type === 'url_verification' && body.challenge) return c.json({ challenge: body.challenge });
    const event = body.event;
    const msg = event?.message;
    if (
      msg?.chat_id &&
      (msg.message_type === 'text' || msg.message_type === 'image' || msg.message_type === 'file')
    ) {
      const content =
        typeof msg.content === 'string'
          ? (JSON.parse(msg.content) as { text?: string; image_key?: string; file_key?: string })
          : msg.content;
      const source: SessionSource = {
        platform: 'feishu',
        chatId: msg.chat_id,
        userId: event?.sender?.sender_id?.open_id,
        threadId: msg.message_id,
      };
      if (msg.message_type === 'text') {
        const text = String(content?.text ?? '').trim();
        if (text) {
          void this.inbound(source, text).catch((e: any) =>
            log.error({ err: e?.message, chatId: source.chatId }, 'feishu inbound failed')
          );
        }
      } else if (msg.message_id) {
        // image → {image_key}, file → {file_key}; the byte download is
        // best-effort, a key-only placeholder stays on failure.
        const key = content?.image_key ?? content?.file_key;
        const image = msg.message_type === 'image';
        if (key) {
          void (async () => {
            const adapter = getAdapter('feishu') as
              | {
                  pullResource?(
                    messageId: string,
                    fileKey: string,
                    image: boolean
                  ): Promise<{ data: Buffer; mediaType?: string } | undefined>;
                }
              | undefined;
            const res = (await adapter?.pullResource?.(msg.message_id!, key, image)) ?? undefined;
            const attachment: InboundAttachment =
              res && res.data.length && res.data.length <= MAX_MEDIA_BYTES
                ? {
                    kind: image ? 'image' : 'file',
                    name: key,
                    ...(res.mediaType ? { mediaType: res.mediaType } : {}),
                    data: res.data.toString('base64'),
                  }
                : { kind: image ? 'image' : 'file', name: key };
            await this.inbound(source, '', [attachment]);
          })().catch((e: any) => log.error({ err: e?.message, chatId: source.chatId }, 'feishu media inbound failed'));
        }
      }
    }
    return c.json({ ok: true });
  }
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Boots the
 * gateway engine when a gateway.json exists (platforms connect in the
 * background; one broken platform never blocks boot) and publishes the
 * `luckyGateway` service. Disposal stops every adapter.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    new LuckyGatewayService(ctx);
    // Inbound → agent turn. dsh-first: the turn rides the SAME seam the chat
    // route uses — the lucky backend provides `luckyAgentBridge` on the host
    // ctx and its turn() drives dsh/loop's invoke with unattended semantics
    // (no one is on a platform chat to answer approvals). Resolved per
    // message: plugin apply runs before the backend registers the bridge.
    // channelOverrides have no per-turn seam on the native driver, so they
    // are not carried here.
    setGatewayCallback((msg, onDelta) => {
      const bridge = ctx.get('luckyAgentBridge') as
        | {
            turn(
              sessionId: string,
              text: string,
              opts?: {
                onDelta?: (delta: string) => void;
                images?: Array<{ data: Uint8Array; mediaType: string; name?: string }>;
              }
            ): Promise<string>;
          }
        | undefined;
      if (!bridge) throw new Error('agent bridge unavailable — lucky backend not ready');
      // Admitted raster attachments ride the turn as native dsh image blocks;
      // everything else (no in-band bytes, non-image kinds) degrades to a
      // prompt text placeholder.
      const images = imageTurnInputs(msg.attachments);
      return bridge.turn(sessionIdOf(msg.source), `${msg.text}${describeAttachments(msg.attachments)}`, {
        ...(onDelta ? { onDelta } : {}),
        ...(images ? { images } : {}),
      });
    });
    void (async () => {
      try {
        if (await gatewayConfigExists()) await initGateway();
      } catch (e: any) {
        log.error({ err: e?.message ?? String(e) }, 'initGateway failed — platforms offline');
      }
    })();
    return () => {
      void shutdownGateway();
    };
  }, 'lucky-gateway.apply()');
}

export type { BasePlatformAdapter, PlatformAdapterFactory } from './base-adapter.js';
export type {
  PlatformConfig,
  GatewayConfig,
  DeliveryTarget,
  SendResult,
  HomeChannel,
  SessionContext,
  SessionSource,
  Platform,
  InboundMessage,
} from './types.js';
export { parseDeliveryTarget, defaultGatewayConfig, defaultPlatformConfig } from './types.js';
export { loadGatewayConfig, saveGatewayConfig, platformConfigFromDict, gatewayConfigExists } from './config.js';
