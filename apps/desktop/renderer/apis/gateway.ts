// Gateway API — visualization + management data from the @lucky/dsh-gateway
// plugin, read through the backend's /api/v1/gateway routes. Status/logs are
// plugin-memory only (boot-scoped, reset on backend restart); config is the
// on-disk ~/.lucky/gateway.json. GET returns camelCase (the plugin's
// PlatformConfig), but the config loader reads snake_case keys — so PUT
// payloads are converted to the on-disk dialect here.

import { getApiBaseUrl } from './base';

export interface GatewayPlatformStatus {
  platform: string;
  state: 'connected' | 'error' | 'disabled';
  error?: string;
}

export interface GatewayPlatformMetrics {
  inbound: number;
  outbound: number;
  failed: number;
}

export interface GatewayLogEntry {
  ts: number;
  scope: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  text: string;
}

export interface GatewayStatusSnapshot {
  available: boolean;
  platforms: GatewayPlatformStatus[];
  connected: string[];
  metrics: Record<string, GatewayPlatformMetrics>;
  logs: GatewayLogEntry[];
}

export interface SessionResetPolicy {
  mode: 'daily' | 'idle' | 'both' | 'none';
  atHour: number;
  idleMinutes: number;
  notify: boolean;
  notifyExcludePlatforms: string[];
  bgProcessMaxAgeHours: number;
}

export interface PlatformConfig {
  enabled: boolean;
  token?: string;
  apiKey?: string;
  homeChannel?: { platform?: string; chatId?: string; name?: string; threadId?: string; userId?: string };
  replyToMode: 'off' | 'first' | 'all';
  gatewayRestartNotification: boolean;
  typingIndicator: boolean;
  typingStatusText?: string;
  channelOverrides: Record<string, unknown>;
  extra: Record<string, unknown>;
}

export interface GatewayConfig {
  platforms: Record<string, PlatformConfig>;
  sessionReset: SessionResetPolicy;
}

const EMPTY_STATUS: GatewayStatusSnapshot = {
  available: false,
  platforms: [],
  connected: [],
  metrics: {},
  logs: [],
};

/** Status snapshot. The backend answers 503 + an empty available:false body
 *  while the dsh host boots — surfaced as data, not an error, so the page
 *  keeps rendering its offline state. */
export async function gatewayStatus(): Promise<GatewayStatusSnapshot> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/gateway/status`);
  if (res.status === 503) return EMPTY_STATUS;
  if (!res.ok) throw new Error(`gateway/status ${res.status}`);
  return (await res.json()) as GatewayStatusSnapshot;
}

/** Recent gateway log ring (last 200 entries). */
export async function gatewayLogs(): Promise<GatewayLogEntry[]> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/gateway/logs`);
  if (res.status === 503) return [];
  if (!res.ok) throw new Error(`gateway/logs ${res.status}`);
  const body = (await res.json()) as { logs?: GatewayLogEntry[] };
  return body.logs ?? [];
}

export async function gatewayConfig(): Promise<GatewayConfig> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/gateway/config`);
  if (!res.ok) throw new Error(`gateway/config ${res.status}`);
  return (await res.json()) as GatewayConfig;
}

const snakePlatform = (p: PlatformConfig): Record<string, unknown> => ({
  enabled: p.enabled,
  token: p.token || undefined,
  api_key: p.apiKey || undefined,
  home_channel: p.homeChannel,
  reply_to_mode: p.replyToMode,
  gateway_restart_notification: p.gatewayRestartNotification,
  typing_indicator: p.typingIndicator,
  typing_status_text: p.typingStatusText || undefined,
  channel_overrides: p.channelOverrides ?? {},
  extra: p.extra ?? {},
});

/** Persist the config (plugin converts to the on-disk snake_case dialect) and
 *  reconnect every platform; the response carries the fresh status snapshot. */
export async function saveGatewayConfig(cfg: GatewayConfig): Promise<{ ok: boolean; status: GatewayStatusSnapshot }> {
  const base = await getApiBaseUrl();
  const body = {
    platforms: Object.fromEntries(Object.entries(cfg.platforms).map(([k, v]) => [k, snakePlatform(v)])),
    session_reset: cfg.sessionReset,
  };
  const res = await fetch(`${base}/api/v1/gateway/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`gateway/config PUT ${res.status}`);
  return (await res.json()) as { ok: boolean; status: GatewayStatusSnapshot };
}

/** Reconnect one platform (load config → connect just that entry). */
export async function reconnectPlatform(platform: string): Promise<{ ok: boolean; error?: string }> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/gateway/platforms/${encodeURIComponent(platform)}/reconnect`, {
    method: 'POST',
  });
  return (await res.json()) as { ok: boolean; error?: string };
}
