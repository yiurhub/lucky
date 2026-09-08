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
import type { DeliveryTarget, PlatformConfig, SendResult, InboundMessage, SessionSource } from './types.js';
import { parseDeliveryTarget } from './types.js';
import logger, { gatewayLogs, type GatewayLogEntry } from './logger.js';
import { buildWebhookRouter } from './platforms/webhook.js';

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
 *  and the reply text goes back to the source platform via the delivery
 *  router. */
type GatewayCallback = (msg: InboundMessage) => Promise<string>;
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
export async function dispatchInbound(msg: InboundMessage): Promise<string> {
  bumpMetric(String(msg.source.platform), 'inbound');
  log.info({ chatId: msg.source.chatId }, `inbound ${String(msg.source.platform)}: ${msg.text.slice(0, 120)}`);
  if (!onInbound) return '(gateway not wired — no callback)';
  return onInbound(msg);
}

/** Register an adapter factory for a platform. Platform modules call this at
 *  import time so `initGateway` can discover them. */
export function registerPlatform(name: string, factory: PlatformAdapterFactory): void {
  factories.set(name, factory);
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

/** Route a delivery to the target platform's adapter (delivery.py DeliveryRouter). */
export async function deliver(target: DeliveryTarget, content: string, replyTo?: string): Promise<SendResult> {
  const adapter = adapters.get(String(target.platform));
  if (!adapter) {
    bumpMetric(String(target.platform), 'failed');
    return { success: false, error: `platform "${target.platform}" not connected` };
  }
  const chatId = target.chatId ?? getHomeChatId(String(target.platform));
  if (!chatId) return { success: false, error: `no chat id + no home channel for "${target.platform}"` };
  const result = await adapter.send(chatId, content, replyTo);
  bumpMetric(String(target.platform), result.success ? 'outbound' : 'failed');
  return result;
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

  /** Full inbound round-trip: dispatch to the agent, deliver the reply to
   *  the origin chat (webhook/feishu adapter handleInbound parity). */
  async inbound(source: SessionSource, text: string): Promise<string | null> {
    const reply = await dispatchInbound({ source, text });
    if (!reply) return null;
    const target = parseDeliveryTarget('origin', source);
    await deliver(target, reply);
    return reply;
  }

  /** Generic webhook POST handler — builds the configured webhook router and
   *  lets it match the incoming path (HMAC + prompt template + dispatch). */
  async handleWebhook(c: HonoContext): Promise<Response> {
    const router = await buildWebhookRouter();
    return router.fetch(c.req.raw, c.env);
  }

  /** Feishu callback handler: URL verification challenge always answers;
   *  text messages dispatch inbound fire-and-forget (immediate 200 ack). */
  async handleFeishu(c: HonoContext): Promise<Response> {
    const body = (await c.req.json().catch(() => ({}))) as {
      type?: string;
      challenge?: string;
      event?: {
        message?: {
          message_type?: string;
          chat_id?: string;
          message_id?: string;
          content?: string | { text?: string };
        };
        sender?: { sender_id?: { open_id?: string } };
      };
    };
    if (body.type === 'url_verification' && body.challenge) return c.json({ challenge: body.challenge });
    const event = body.event;
    if (event?.message?.message_type === 'text' && event.message.chat_id) {
      const content =
        typeof event.message.content === 'string'
          ? (JSON.parse(event.message.content) as { text?: string }).text
          : event.message.content?.text;
      const text = String(content ?? '');
      if (text.trim()) {
        const source: SessionSource = {
          platform: 'feishu',
          chatId: event.message.chat_id,
          userId: event.sender?.sender_id?.open_id,
          threadId: event.message.message_id,
        };
        void this.inbound(source, text.trim()).catch((e: any) =>
          log.error({ err: e?.message, chatId: source.chatId }, 'feishu inbound failed')
        );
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
    setGatewayCallback((msg) => {
      const bridge = ctx.get('luckyAgentBridge') as
        | { turn(sessionId: string, text: string): Promise<string> }
        | undefined;
      if (!bridge) throw new Error('agent bridge unavailable — lucky backend not ready');
      return bridge.turn(sessionIdOf(msg.source), msg.text);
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
