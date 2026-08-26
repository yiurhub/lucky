/** Gateway entrypoint + platform registry — Hermes `gateway/run.py` + the
 *  platform discovery parity. `initGateway()` (called from bootstrap) loads
 *  the config and connects every enabled platform that has a registered
 *  adapter factory; `deliver()` routes a send to the right adapter; the
 *  registry is the single place platform modules register themselves.
 *
 *  One broken platform never blocks the others: each connect runs in its own
 *  try/catch and lands in `status` so the gateway stays partially up. */
import type { BasePlatformAdapter, PlatformAdapterFactory } from './base-adapter.js';
import { loadGatewayConfig, type platformConfigFromDict } from './config.js';
import type { DeliveryTarget, PlatformConfig, SendResult, InboundMessage } from './types.js';
import createLogger from '@/utils/logger.js';
const log = createLogger('gateway');

/** Registered adapter factories by platform name (telegram, discord, …). */
const factories = new Map<string, PlatformAdapterFactory>();
/** Live adapters by platform name (only connected ones). */
const adapters = new Map<string, BasePlatformAdapter>();
/** Per-platform connect status (connected / error). */
const status = new Map<string, { state: 'connected' | 'error' | 'disabled'; error?: string }>();

/** Inbound-message dispatcher — set by bootstrap (like setCronCallback). When
 *  a platform adapter receives a message, it calls this with an InboundMessage
 *  and the gateway routes it to the agent as a turn, then delivers the reply
 *  back to the source platform. */
type GatewayCallback = (msg: InboundMessage) => Promise<string>;
let onInbound: GatewayCallback | null = null;
export function setGatewayCallback(fn: GatewayCallback): void {
  onInbound = fn;
}
/** Dispatch an inbound message to the agent (called by platform adapters). */
export async function dispatchInbound(msg: InboundMessage): Promise<string> {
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
    } else {
      status.set(name, { state: 'error', error: 'connect returned false' });
    }
  } catch (e: any) {
    status.set(name, { state: 'error', error: e?.message ?? String(e) });
  }
}

/** Load the gateway config and connect every enabled platform (bootstrap hook).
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
  try {
    const { TelegramAdapter } = await import('./platforms/telegram.js');
    registerPlatform('telegram', (config) => new TelegramAdapter());
    void TelegramAdapter; // referenced for the import side-effect
  } catch (e: any) {
    log.debug({ err: e?.message }, 'telegram adapter load skipped');
  }
  try {
    const { DiscordAdapter } = await import('./platforms/discord.js');
    registerPlatform('discord', (config) => new DiscordAdapter());
    void DiscordAdapter;
  } catch (e: any) {
    log.debug({ err: e?.message }, 'discord adapter load skipped');
  }
  try {
    const { FeishuAdapter } = await import('./platforms/feishu.js');
    registerPlatform('feishu', (config) => new FeishuAdapter());
    void FeishuAdapter;
  } catch (e: any) {
    log.debug({ err: e?.message }, 'feishu adapter load skipped');
  }
  try {
    const { WeComAdapter } = await import('./platforms/wecom.js');
    registerPlatform('wecom', (config) => new WeComAdapter());
    void WeComAdapter;
  } catch (e: any) {
    log.debug({ err: e?.message }, 'wecom adapter load skipped');
  }
  try {
    const { DingTalkAdapter } = await import('./platforms/dingtalk.js');
    registerPlatform('dingtalk', (config) => new DingTalkAdapter());
    void DingTalkAdapter;
  } catch (e: any) {
    log.debug({ err: e?.message }, 'dingtalk adapter load skipped');
  }
  try {
    const { WeixinAdapter } = await import('./platforms/weixin.js');
    registerPlatform('weixin', (config) => new WeixinAdapter());
    void WeixinAdapter;
  } catch (e: any) {
    log.debug({ err: e?.message }, 'weixin adapter load skipped');
  }
  try {
    const { QQBotAdapter } = await import('./platforms/qqbot.js');
    registerPlatform('qqbot', (config) => new QQBotAdapter());
    void QQBotAdapter;
  } catch (e: any) {
    log.debug({ err: e?.message }, 'qqbot adapter load skipped');
  }
}

/** Disconnect every live adapter (shutdown). */
export async function shutdownGateway(): Promise<void> {
  await Promise.allSettled([...adapters.values()].map((a) => a.disconnect()));
  adapters.clear();
}

/** Route a delivery to the target platform's adapter (delivery.py DeliveryRouter).
 *  Returns the send result; `{success:false}` when the platform isn't connected
 *  or the target has no chat id + no home channel. */
export async function deliver(target: DeliveryTarget, content: string, replyTo?: string): Promise<SendResult> {
  const adapter = adapters.get(String(target.platform));
  if (!adapter) return { success: false, error: `platform "${target.platform}" not connected` };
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
