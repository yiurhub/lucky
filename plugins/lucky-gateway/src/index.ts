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
import {
  loadGatewayConfig,
  readGatewayConfigFile,
  writeGatewayConfigDocument,
  gatewayConfigExists,
  secretRef,
} from './config.js';
import {
  migrateGatewaySecrets,
  resolveSecrets,
  secretSlotsOf,
  type CredentialFace,
  type MigrationPlan,
} from './migrate.js';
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

/** Adapter factories by adapter type (telegram, discord, …) — one factory
 *  serves every instance of its type. */
const factories = new Map<string, PlatformAdapterFactory>();
/** Adapter types that receive over an HTTP mount instead of a live adapter. */
const ROUTE_MOUNTED = new Set(['webhook']);
/** Live adapters by instance id (only connected ones). */
const adapters = new Map<string, BasePlatformAdapter>();
/** Per-instance connect status (connected / error / disabled). */
const status = new Map<
  string,
  { platform: string; state: 'connected' | 'error' | 'disabled'; error?: string }
>();
/** Per-instance message counters since boot (visualization stats). */
const metrics = new Map<string, { inbound: number; outbound: number; failed: number }>();
const bumpMetric = (id: string, key: 'inbound' | 'outbound' | 'failed'): void => {
  let m = metrics.get(id);
  if (!m) {
    m = { inbound: 0, outbound: 0, failed: 0 };
    metrics.set(id, m);
  }
  m[key] += 1;
};

/** The dsh credential seam, read per connect so a host that loads its
 *  credential provider after this plugin is still reached. Null on a host
 *  that composes none — a config declaring references then fails loud. */
let hostCtx: Context | null = null;
const credentialSeam = (): CredentialFace | null =>
  (hostCtx?.get('credentials') as CredentialFace | undefined) ?? null;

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

/** Session id one inbound message drives: the instance's bound session, or
 *  none — the bridge then creates one through dsh's own session seam, and the
 *  id it returns is what the caller binds. Nothing here derives an id: a
 *  content-addressed one survives its own deletion and comes back as a ghost. */
async function boundSessionIdOf(instanceId: string): Promise<string> {
  const chosen = (await loadGatewayConfig()).platforms[instanceId]?.sessionId;
  return chosen ?? '';
}

/** Persist one instance's session binding — the one document write the picker
 *  route and the first-conversation auto-bind both use. `onlyIfUnset` leaves an
 *  explicit choice alone, so a turn that started before the operator picked a
 *  session cannot overwrite the pick. False for an instance the file lacks. */
async function writeSessionBinding(
  instanceId: string,
  sessionId: string | null,
  onlyIfUnset = false
): Promise<boolean> {
  const doc = (await readGatewayConfigFile()) ?? {};
  const platforms = (doc.platforms ?? {}) as Record<string, Record<string, unknown>>;
  const entry = platforms[instanceId];
  if (!entry || (onlyIfUnset && entry.session_id)) return false;
  if (sessionId) entry.session_id = sessionId;
  else delete entry.session_id;
  await writeGatewayConfigDocument({ ...doc, platforms });
  return true;
}

/** Senders an instance admits (Hermes `authz_mixin._is_user_authorized`).
 *  `extra.allow_from` lists the user ids allowed to drive it, comma-separated;
 *  `*` among them admits everyone. Listing senders is opt-in — an instance that
 *  lists nobody is unrestricted, because a gate that closes on an unconfigured
 *  bot locks out one that was already working. A webhook instance is exempt:
 *  its routes already authenticated the caller by HMAC, so no sender identity
 *  exists to list. */
function senderAdmitted(config: PlatformConfig | undefined, source: SessionSource): boolean {
  if (config?.platform === 'webhook') return true;
  const raw = config?.extra.allow_from;
  const ids = (Array.isArray(raw) ? raw : String(raw ?? '').split(','))
    .map((v) => String(v).trim())
    .filter(Boolean);
  if (ids.length === 0) return true;
  return ids.includes('*') || (!!source.userId && ids.includes(String(source.userId)));
}

/** When each sender was last refused, so a flood of unauthorized messages
 *  cannot turn the refusal itself into a relay (authz_mixin rate-limits its
 *  unauthorized-DM response for the same reason). */
const refusedAt = new Map<string, number>();
const REFUSAL_WINDOW_MS = 60_000;

/** Refuse one unauthorized sender: a warning naming who was turned away (an
 *  operator has to see it), and one message back telling the sender so — a
 *  silent drop reads as a broken bot to a legitimate user the operator has not
 *  listed yet. Repeats inside the window answer nothing. */
function refuseSender(source: SessionSource): string {
  const key = `${String(source.platform)}:${source.userId ?? ''}`;
  const now = Date.now();
  if (now - (refusedAt.get(key) ?? 0) < REFUSAL_WINDOW_MS) return '';
  if (refusedAt.size > 1000) refusedAt.clear();
  refusedAt.set(key, now);
  return '抱歉，我还没有被授权与你对话。';
}

/** Dispatch an inbound message to the agent (called by platform adapters). */
export async function dispatchInbound(msg: InboundMessage, onDelta?: (delta: string) => void): Promise<string> {
  bumpMetric(String(msg.source.platform), 'inbound');
  const config = (await loadGatewayConfig()).platforms[String(msg.source.platform)];
  if (!senderAdmitted(config, msg.source)) {
    log.warn(
      { platform: msg.source.platform, userId: msg.source.userId, chatId: msg.source.chatId },
      'unauthorized sender refused'
    );
    return refuseSender(msg.source);
  }
  log.info({ chatId: msg.source.chatId }, `inbound ${String(msg.source.platform)}: ${msg.text.slice(0, 120)}`);
  if (!onInbound) return '(gateway not wired — no callback)';
  return onInbound(msg, onDelta);
}

/** Register an adapter factory for a platform type. Platform modules call
 *  this at import time so `initGateway` can discover them; every instance of
 *  that type is built through the one factory, from its own config. */
export function registerPlatform(name: string, factory: PlatformAdapterFactory): void {
  factories.set(name, factory);
}

/** Failures a retry cannot fix (hermes `_send_chunk`'s permanent list) and
 *  failures it must not retry — a timeout may already have delivered. */
const PERMANENT_SEND_ERROR = /invalid|forbidden|not found|bad request|unauthorized/i;
const TIMEOUT_SEND_ERROR = /timeout|timed out|etimedout|aborted/i;
/** Server-requested backoff — Telegram answers flood control with
 *  "Too Many Requests: retry after N", which beats our own schedule. */
const RETRY_AFTER_SECONDS = /retry\s+(?:in\s+)?(\d+(?:\.\d+)?)/i;
const SEND_ATTEMPTS = 3;
const SEND_BACKOFF_MS = 1000;

/** Send once, retrying a transient failure up to 3× at 1s/2s backoff
 *  (base.py:4196). A permanent failure or a timeout returns as it came back,
 *  and a server-requested retry after is waited out instead of the schedule. */
async function sendWithRetry(attemptSend: () => Promise<SendResult>): Promise<SendResult> {
  for (let attempt = 0; ; attempt++) {
    const result = await attemptSend();
    const error = result.error ?? '';
    if (result.success || attempt >= SEND_ATTEMPTS - 1) return result;
    if (PERMANENT_SEND_ERROR.test(error) || TIMEOUT_SEND_ERROR.test(error)) return result;
    const requested = RETRY_AFTER_SECONDS.exec(error)?.[1];
    const delay = requested ? Number(requested) * 1000 : SEND_BACKOFF_MS * 2 ** attempt;
    log.warn({ err: error, attempt: attempt + 1, delayMs: delay }, 'send failed — retrying');
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

/** Wrap an adapter's outbound delivery methods so every send — including the
 *  adapters' own reply-to-origin sends that never pass through deliver() —
 *  bumps the platform's outbound/failed counters, lands a delivery log and
 *  gets one retry policy. Typing indicators, streaming progressive edits of an
 *  already-counted message, and WS management frames stay uncounted. */
function instrumentOutbound(adapter: BasePlatformAdapter): void {
  const send = adapter.send.bind(adapter);
  adapter.send = async (chatId, content, replyTo, metadata) => {
    const result = await sendWithRetry(() => send(chatId, content, replyTo, metadata));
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
      const result = await sendWithRetry(() => sendImage(chatId, image, caption, metadata));
      bumpMetric(adapter.platform, result.success ? 'outbound' : 'failed');
      return result;
    };
  }
}

/** Connect one instance by config; never throws. The declared credential
 *  references resolve first, so a bot whose secret is missing reports that
 *  instead of connecting secretless. */
async function connectPlatform(instanceId: string, config: PlatformConfig): Promise<void> {
  if (!config.enabled) {
    status.set(instanceId, { platform: config.platform, state: 'disabled' });
    return;
  }
  let resolved: PlatformConfig;
  try {
    resolved = await resolveSecrets(credentialSeam(), instanceId, config);
  } catch (e: any) {
    status.set(instanceId, { platform: config.platform, state: 'error', error: e?.message ?? String(e) });
    log.error({ err: e?.message ?? String(e) }, `credentials for ${instanceId} unresolved`);
    return;
  }
  const factory = factories.get(config.platform);
  if (!factory) {
    // A route-mounted type receives over HTTP rather than a socket, so having
    // no adapter is its normal state rather than a failure.
    status.set(
      instanceId,
      ROUTE_MOUNTED.has(config.platform)
        ? { platform: config.platform, state: 'connected' }
        : { platform: config.platform, state: 'error', error: `no adapter registered for "${config.platform}"` }
    );
    return;
  }
  const adapter = factory(resolved, instanceId);
  instrumentOutbound(adapter);
  try {
    const ok = await adapter.connect({ config: resolved, isReconnect: false });
    if (ok) {
      adapters.set(instanceId, adapter);
      status.set(instanceId, { platform: config.platform, state: 'connected' });
      log.info(`connected ${instanceId} (${config.platform})`);
    } else {
      status.set(instanceId, { platform: config.platform, state: 'error', error: 'connect returned false' });
    }
  } catch (e: any) {
    status.set(instanceId, { platform: config.platform, state: 'error', error: e?.message ?? String(e) });
    log.error({ err: e?.message ?? String(e) }, `connect ${instanceId} failed`);
  }
}

/** Load the gateway config and connect every instance (plugin hook). No-op
 *  when no config exists or no instance is enabled. */
export async function initGateway(): Promise<void> {
  await registerBundledPlatforms();
  const cfg = await loadGatewayConfig();
  for (const [id, pcfg] of Object.entries(cfg.platforms)) {
    await connectPlatform(id, pcfg);
  }
}

/** Register every bundled platform adapter (telegram, discord, …). Lazy-imported
 *  so a missing optional dependency never breaks the gateway core. */
async function registerBundledPlatforms(): Promise<void> {
  const bundles: Array<[string, Promise<{ new (instanceId: string): BasePlatformAdapter }>]> = [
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
      registerPlatform(platform, (_cfg, instanceId) => new Adapter(instanceId));
    } catch (e: any) {
      log.debug({ err: e?.message }, `${platform} adapter load skipped`);
    }
  }
}

/** Disconnect every live adapter (shutdown / config reload). */
export async function shutdownGateway(): Promise<void> {
  await Promise.allSettled([...adapters.values()].map((a) => a.disconnect()));
  adapters.clear();
  status.clear();
  log.info('gateway stopped');
}

/** Route a delivery to the target instance's adapter (delivery.py DeliveryRouter).
 *  Metrics + the delivery log ride the instrumented adapter.send, so the
 *  adapters' own reply sends count through the same wrap — only the
 *  not-connected rejection is counted here (it never reaches a send). */
export async function deliver(target: DeliveryTarget, content: string, replyTo?: string): Promise<SendResult> {
  const adapter = adapters.get(String(target.platform));
  if (!adapter) {
    bumpMetric(String(target.platform), 'failed');
    return { success: false, error: `instance "${target.platform}" not connected` };
  }
  const chatId =
    target.chatId ?? (await loadGatewayConfig()).platforms[String(target.platform)]?.homeChannel?.chatId;
  if (!chatId) return { success: false, error: `no chat id + no home channel for "${target.platform}"` };
  return adapter.send(chatId, content, replyTo);
}

/** Progressive-edit sink for one inbound message's reply (streaming.ts). */
export function streamSink(msg: InboundMessage): StreamedReply {
  const instanceId = String(msg.source.platform);
  return createStreamedReply(adapters.get(instanceId)?.kind ?? '', instanceId, String(msg.source.chatId), getAdapter);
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

/** Connected instance ids (for SessionContext.connectedPlatforms). */
export function getConnectedInstances(): string[] {
  return [...adapters.keys()];
}

/** Get a connected adapter by instance id (for mounting webhook routes etc). */
export function getAdapter(instanceId: string): BasePlatformAdapter | undefined {
  return adapters.get(instanceId);
}

/** Snapshot of every instance's status (for the gateway dashboard / health). */
export function getGatewayStatus(): GatewayStatusSnapshot['platforms'] {
  return [...status.entries()].map(([id, s]) => ({ id, ...s }));
}

/** Recent in-memory log ring (visualization log viewer). */
export function getGatewayLogs(): GatewayLogEntry[] {
  return gatewayLogs();
}

/** Visualization snapshot for the gateway page. Every row is one instance:
 *  `id` addresses it, `platform` says which adapter type runs it. */
export interface GatewayStatusSnapshot {
  available: boolean;
  platforms: Array<{ id: string; platform: string; state: string; error?: string }>;
  connected: string[];
  metrics: Record<string, { inbound: number; outbound: number; failed: number }>;
  logs: GatewayLogEntry[];
}

function statusSnapshot(): GatewayStatusSnapshot {
  return {
    available: true,
    platforms: getGatewayStatus(),
    connected: getConnectedInstances(),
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

  /** Persist the config and reconnect instances to match it. */
  async updateConfig(cfg: unknown): Promise<void> {
    await writeGatewayConfigDocument(cfg as Record<string, unknown>);
    await shutdownGateway();
    await initGateway();
  }

  /** Reconnect one instance (load config → connect just that entry). */
  async reconnect(instanceId: string): Promise<{ ok: boolean; error?: string }> {
    const adapter = adapters.get(instanceId);
    if (adapter) {
      await adapter.disconnect().catch(() => undefined);
      adapters.delete(instanceId);
    }
    const cfg = await loadGatewayConfig();
    const pcfg = cfg.platforms[instanceId];
    if (!pcfg) return { ok: false, error: `instance "${instanceId}" not configured` };
    await connectPlatform(instanceId, pcfg);
    const s = status.get(instanceId);
    return s?.state === 'connected' ? { ok: true } : { ok: false, error: s?.error ?? 'connect failed' };
  }

  /** Point an instance at the session it drives, or clear the binding so the
   *  next conversation creates its own through dsh's session seam. Only the
   *  next turn reads it, so nothing reconnects. */
  async setSessionBinding(instanceId: string, sessionId: string | null): Promise<{ ok: boolean; error?: string }> {
    return (await writeSessionBinding(instanceId, sessionId))
      ? { ok: true }
      : { ok: false, error: `instance "${instanceId}" not configured` };
  }

  /** The reference one instance's secret slot writes to. A slot the instance
   *  already declares answers as-is; a slot its platform takes but its file
   *  predates (a platform that gained a field, or an instance created before
   *  one existed) gets the reference its own id derives, declared on the spot —
   *  the same name `credentialRefsOf` would have minted, so a stored secret is
   *  never orphaned. A slot the platform does not take stays undeclared, so a
   *  write cannot land under a name no adapter reads. */
  async credentialRef(instanceId: string, slot: string): Promise<string | null> {
    const doc = (await readGatewayConfigFile()) ?? {};
    const platforms = (doc.platforms ?? {}) as Record<string, Record<string, unknown>>;
    const entry = platforms[instanceId];
    if (!entry || typeof entry.platform !== 'string') return null;
    const refs = (entry.credential_refs ?? {}) as Record<string, string>;
    if (refs[slot]) return refs[slot];
    // A route-mounted type has no credential slots: each webhook route carries
    // its own shared secret in `extra.routes`, so nothing would read a slot.
    if (ROUTE_MOUNTED.has(entry.platform) || !secretSlotsOf(entry.platform).includes(slot)) return null;
    const ref = secretRef(instanceId, slot);
    entry.credential_refs = { ...refs, [slot]: ref };
    await writeGatewayConfigDocument({ ...doc, platforms });
    log.info({ instance: instanceId, slot }, 'credential slot declared');
    return ref;
  }

  /** Reset one gateway conversation: drop the instance's binding, so the next
   *  inbound message creates a session through dsh's own seam and binds that.
   *  dsh has no session reset — its log is append-only and its delete is a
   *  one-way archive — so starting over IS a new session, and nothing here
   *  archives: the conversation an operator started over from stays listed. */
  async resetSession(instanceId: string): Promise<{ ok: boolean; error?: string }> {
    return (await writeSessionBinding(instanceId, null))
      ? { ok: true }
      : { ok: false, error: `instance "${instanceId}" not configured` };
  }

  /** Full inbound round-trip: dispatch to the agent, deliver the reply to
   *  the origin chat (webhook/feishu adapter handleInbound parity). */
  async inbound(source: SessionSource, text: string, attachments?: InboundAttachment[]): Promise<string | null> {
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

  /** Feishu callback handler. Unverifiable callbacks are refused before
   *  anything else runs — the endpoint is public, and a challenge echoed back
   *  to a stranger is endpoint control handed out for free. Then the URL
   *  verification challenge answers, and text/image/file messages dispatch
   *  inbound fire-and-forget (immediate 200 ack); media bytes ride the
   *  message-resource API (image/file key). `instanceId` names the instance
   *  the callback URL belongs to; a setup with exactly one feishu instance
   *  resolves it without one. */
  async handleFeishu(c: HonoContext, instanceId?: string): Promise<Response> {
    const raw = await c.req.text();
    let body: {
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
    try {
      body = JSON.parse(raw) as typeof body;
    } catch {
      return c.json({ code: 400, msg: 'invalid json' }, 400);
    }
    const target = await resolveFeishuInstance(instanceId);
    const verifier = target ? getAdapter(target) : undefined;
    if (!target || !verifier?.verifyCallback?.(c.req.raw.headers, raw, body)) {
      log.warn({ instance: target }, 'feishu callback refused — unverifiable');
      return c.json({ code: 401, msg: 'unauthorized' }, 401);
    }
    if (body.type === 'url_verification' && body.challenge) return c.json({ challenge: body.challenge });
    const event = body.event;
    const msg = event?.message;
    if (msg?.chat_id && (msg.message_type === 'text' || msg.message_type === 'image' || msg.message_type === 'file')) {
      const content =
        typeof msg.content === 'string'
          ? (JSON.parse(msg.content) as { text?: string; image_key?: string; file_key?: string })
          : msg.content;
      const source: SessionSource = {
        platform: target,
        chatId: msg.chat_id,
        userId: event?.sender?.sender_id?.open_id,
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
            const adapter = getAdapter(target) as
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

/** Feishu instance a callback belongs to: the one the URL names, else the sole
 *  configured feishu instance. `undefined` when neither answers, so a callback
 *  no instance owns is refused rather than attributed to whichever is first. */
async function resolveFeishuInstance(instanceId?: string): Promise<string | undefined> {
  if (instanceId) return instanceId;
  const cfg = await loadGatewayConfig();
  const ids = Object.entries(cfg.platforms)
    .filter(([, p]) => p.platform === 'feishu')
    .map(([id]) => id);
  return ids.length === 1 ? ids[0] : undefined;
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Converts a
 * pre-seam config once, then boots the gateway engine when a gateway.json
 * exists (instances connect in the background; a broken one never blocks
 * boot) and publishes the `luckyGateway` service. Disposal stops every
 * adapter.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    new LuckyGatewayService(ctx);
    hostCtx = ctx;
    // Inbound → agent turn. dsh-first: the turn rides the SAME seam the chat
    // route uses — the lucky backend provides `luckyAgentBridge` on the host
    // ctx and its turn() drives dsh/loop's invoke with unattended semantics
    // (no one is on a platform chat to answer approvals). Resolved per
    // message: plugin apply runs before the backend registers the bridge.
    setGatewayCallback(async (msg, onDelta) => {
      const bridge = ctx.get('luckyAgentBridge') as
        | {
            createSession(): Promise<string>;
            turn(
              sessionId: string,
              text: string,
              opts?: {
                onDelta?: (delta: string) => void;
                images?: Array<{ data: Uint8Array; mediaType: string; name?: string }>;
              }
            ): Promise<{ sessionId: string; reply: string }>;
          }
        | undefined;
      if (!bridge) throw new Error('agent bridge unavailable — lucky backend not ready');
      // Admitted raster attachments ride the turn as native dsh image blocks;
      // everything else (no in-band bytes, non-image kinds) degrades to a
      // prompt text placeholder.
      const images = imageTurnInputs(msg.attachments);
      const instanceId = String(msg.source.platform);
      /** Bind the instance to a session; a failed write is a panel showing the
       *  wrong session, never a failed reply. */
      const bind = async (sessionId: string, onlyIfUnset = false): Promise<void> => {
        await writeSessionBinding(instanceId, sessionId, onlyIfUnset).catch((e: unknown) =>
          log.warn({ err: (e as Error)?.message ?? String(e) }, 'session auto-bind failed')
        );
      };
      let id = await boundSessionIdOf(instanceId);
      // An unbound instance has no session yet: create one through dsh's seam
      // and bind it BEFORE the turn. Binding after would leave a second
      // first-message running in a session of its own, only one of which the
      // instance can ever be on.
      if (!id) {
        id = await bridge.createSession();
        await bind(id, true);
      }
      const result = await bridge.turn(id, `${msg.text}${describeAttachments(msg.attachments)}`, {
        ...(onDelta ? { onDelta } : {}),
        ...(images ? { images } : {}),
      });
      // The bound session was deleted while the turn was being prepared and the
      // bridge answered from a fresh one — that id is the instance's now.
      if (result.sessionId !== id) await bind(result.sessionId);
      return result.reply;
    });
    void (async () => {
      try {
        if (!(await gatewayConfigExists())) return;
        const plan: MigrationPlan | null = await migrateGatewaySecrets(credentialSeam());
        if (plan) log.info({ secrets: plan.secrets.length }, 'gateway config migrated to credential references');
        await initGateway();
      } catch (e: any) {
        log.error({ err: e?.message ?? String(e) }, 'initGateway failed — instances offline');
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
export {
  loadGatewayConfig,
  platformConfigFromDict,
  gatewayConfigExists,
  secretRef,
  credentialRefsOf,
} from './config.js';
export { migrateGatewaySecrets, planSecretMigration, resolveSecrets } from './migrate.js';
