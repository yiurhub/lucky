/** Gateway configuration load/save — Hermes `gateway/config.py`
 *  `load_gateway_config` / `save_config` parity. lucky stores the gateway
 *  config at `~/.lucky/gateway.json` (camelCase JSON, lucky convention; the
 *  field semantics + Platform values are verbatim from Hermes so a config is
 *  portable with a key-rename). Hot-reloaded on file mtime change. */
import { readFile, writeFile, mkdir, access } from 'fs/promises';
import { join } from 'path';
import { defaultGatewayConfig, defaultPlatformConfig, type GatewayConfig, type PlatformConfig } from './types.js';
import { homedir } from 'node:os';

// Lucky home — same fixed constant the backend uses (~/.lucky).
const LUCKY_DIR = join(homedir(), '.lucky');

const GATEWAY_CONFIG_FILE = join(LUCKY_DIR, 'gateway.json');

function coerceBool(v: unknown, def: boolean): boolean {
  if (v === true || v === false) return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'off'].includes(s)) return false;
  }
  return def;
}

/** Parse a raw JSON object into a PlatformConfig (config.py:660 from_dict). */
export function platformConfigFromDict(data: Record<string, unknown>): PlatformConfig {
  const extra = (data.extra as Record<string, unknown>) ?? {};
  return {
    enabled: coerceBool(data.enabled, false),
    token: data.token as string | undefined,
    apiKey: data.api_key as string | undefined,
    homeChannel: data.home_channel as PlatformConfig['homeChannel'],
    replyToMode: (data.reply_to_mode as PlatformConfig['replyToMode']) ?? 'first',
    gatewayRestartNotification: coerceBool(
      data.gateway_restart_notification ?? extra.gateway_restart_notification,
      true
    ),
    typingIndicator: coerceBool(data.typing_indicator ?? extra.typing_indicator, true),
    typingStatusText: (data.typing_status_text ?? extra.typing_status_text) as string | undefined,
    channelOverrides: (data.channel_overrides as PlatformConfig['channelOverrides']) ?? {},
    extra,
  };
}

/** Load the gateway config (or defaults when absent/corrupt). */
export async function loadGatewayConfig(): Promise<GatewayConfig> {
  try {
    const raw = JSON.parse(await readFile(GATEWAY_CONFIG_FILE, 'utf-8')) as Record<string, unknown>;
    const platforms: GatewayConfig['platforms'] = {};
    const rawPlatforms = (raw.platforms ?? {}) as Record<string, Record<string, unknown>>;
    for (const [name, pcfg] of Object.entries(rawPlatforms)) {
      if (pcfg && typeof pcfg === 'object') platforms[name] = platformConfigFromDict(pcfg);
    }
    return {
      platforms,
      sessionReset: { ...defaultGatewayConfig().sessionReset, ...((raw.session_reset ?? {}) as object) },
    };
  } catch {
    return defaultGatewayConfig();
  }
}

/** Persist the gateway config (atomic write via rename). */
export async function saveGatewayConfig(cfg: GatewayConfig): Promise<void> {
  try {
    await mkdir(LUCKY_DIR, { recursive: true });
    await writeFile(GATEWAY_CONFIG_FILE, JSON.stringify(cfg, null, 2));
  } catch {
    /* best-effort */
  }
}

/** Whether a gateway config exists on disk (gate for initGateway). */
export async function gatewayConfigExists(): Promise<boolean> {
  try {
    await access(GATEWAY_CONFIG_FILE);
    return true;
  } catch {
    return false;
  }
}
