/** Gateway data model — Hermes `gateway/config.py` + `session.py` + `delivery.py`
 *  parity. These are the contracts every platform connector, the delivery
 *  router, and the session store build on. Field names + semantics are
 *  verbatim from the Python dataclasses so the on-disk gateway.json shape is
 *  interchangeable and the system-prompt injection reads identically. */

/** Supported messaging platforms (Hermes `Platform` enum, config.py:272). The
 *  built-in set; plugin platforms extend this at runtime via the registry. */
export type Platform =
  | 'local'
  | 'telegram'
  | 'discord'
  | 'whatsapp'
  | 'whatsapp_cloud'
  | 'slack'
  | 'signal'
  | 'mattermost'
  | 'matrix'
  | 'homeassistant'
  | 'email'
  | 'sms'
  | 'dingtalk'
  | 'api_server'
  | 'webhook'
  | 'msgraph_webhook'
  | 'feishu'
  | 'wecom'
  | 'wecom_callback'
  | 'weixin'
  | 'bluebubbles'
  | 'qqbot'
  | 'yuanbao'
  | 'relay';

/** Default destination for a platform (config.py:421). When a cron job
 *  specifies deliver="telegram" without a chat id, the message goes here. */
export interface HomeChannel {
  platform: Platform | string;
  chatId: string;
  name: string;
  threadId?: string;
  userId?: string;
  scopeId?: string;
}

/** Controls when sessions reset / lose context (config.py:486). */
export interface SessionResetPolicy {
  mode: 'daily' | 'idle' | 'both' | 'none';
  atHour: number;
  idleMinutes: number;
  notify: boolean;
  notifyExcludePlatforms: string[];
  bgProcessMaxAgeHours: number;
}

export const DEFAULT_RESET_POLICY: SessionResetPolicy = {
  mode: 'none',
  atHour: 4,
  idleMinutes: 1440,
  notify: true,
  notifyExcludePlatforms: ['api_server', 'webhook'],
  bgProcessMaxAgeHours: 24,
};

/** Per-channel model/provider/system_prompt override (config.py:544). */
export interface ChannelOverride {
  model?: string;
  provider?: string;
  systemPrompt?: string;
}

/** Configuration for a single messaging platform (config.py:594). */
export interface PlatformConfig {
  enabled: boolean;
  token?: string;
  apiKey?: string;
  homeChannel?: HomeChannel;
  replyToMode: 'off' | 'first' | 'all';
  gatewayRestartNotification: boolean;
  typingIndicator: boolean;
  typingStatusText?: string;
  channelOverrides: Record<string, ChannelOverride>;
  extra: Record<string, unknown>;
}

export function defaultPlatformConfig(): PlatformConfig {
  return {
    enabled: false,
    replyToMode: 'first',
    gatewayRestartNotification: true,
    typingIndicator: true,
    channelOverrides: {},
    extra: {},
  };
}

/** Top-level gateway configuration (config.py GatewayConfig). */
export interface GatewayConfig {
  platforms: Partial<Record<Platform | string, PlatformConfig>>;
  sessionReset: SessionResetPolicy;
}

export function defaultGatewayConfig(): GatewayConfig {
  return { platforms: {}, sessionReset: { ...DEFAULT_RESET_POLICY } };
}

/** Where a message came from (session.py:148 SessionSource). */
export interface SessionSource {
  platform: Platform | string;
  chatId: string;
  threadId?: string;
  userId?: string;
  name?: string;
}

/** Full context for a session — injected into the system prompt so the agent
 *  knows where messages come from + where it can deliver (session.py:313). */
export interface SessionContext {
  source: SessionSource;
  connectedPlatforms: string[];
  homeChannels: Record<string, HomeChannel>;
  sharedMultiUserSession: boolean;
  sessionKey: string;
  sessionId: string;
  createdAt?: number;
  updatedAt?: number;
}

/** A single delivery target (delivery.py:213). `platform:chat_id[:thread_id]`. */
export interface DeliveryTarget {
  platform: Platform | string;
  chatId?: string;
  threadId?: string;
  isOrigin: boolean;
  isExplicit: boolean;
}

/** Parse a delivery target string (delivery.py DeliveryTarget.parse). */
export function parseDeliveryTarget(target: string, origin?: SessionSource): DeliveryTarget {
  const t = target.trim();
  const lower = t.toLowerCase();
  if (lower === 'origin') {
    if (origin) {
      return {
        platform: origin.platform,
        chatId: origin.chatId,
        threadId: origin.threadId,
        isOrigin: true,
        isExplicit: false,
      };
    }
    return { platform: 'local', isOrigin: true, isExplicit: false };
  }
  if (lower === 'local') return { platform: 'local', isOrigin: false, isExplicit: false };
  // platform[:chat_id[:thread_id]]
  const parts = t.split(':');
  const platform = parts[0]!.toLowerCase();
  if (parts.length === 1) return { platform, isOrigin: false, isExplicit: false };
  const chatId = parts[1];
  const threadId = parts[2];
  return { platform, chatId, threadId, isOrigin: false, isExplicit: true };
}

/** Result of a platform send (base.py SendResult). */
export interface SendResult {
  success: boolean;
  messageId?: string;
  error?: string;
}

/** One media attachment riding an inbound platform message. `data` is the
 *  canonical base64 of the bytes when the adapter could pull them in-band
 *  (image kind only — the durable attachment store admits raster images);
 *  entries without `data` degrade to a text description in the prompt. */
export interface InboundAttachment {
  kind: 'image' | 'voice' | 'video' | 'file';
  mediaType?: string;
  name?: string;
  data?: string;
  url?: string;
}

/** An incoming message from a platform (the gateway's universal inbound
 *  shape every adapter produces for the agent loop). */
export interface InboundMessage {
  source: SessionSource;
  text: string;
  replyToMessageId?: string;
  attachments?: InboundAttachment[];
  raw?: unknown;
}
