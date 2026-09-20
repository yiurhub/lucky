/** Gateway credentials on the dsh credential seam. An instance declares
 *  references (`credentialRefs`: config slot → reference); the values live in
 *  the provider-managed store or the environment and are resolved per connect,
 *  so a rotated token reaches the next connect without a config edit. */

import logger from './logger.js'
import type { PlatformConfig } from './types.js'

const log = logger('gateway')

/** Structural view of the dsh credential seam — the plugin holds no package
 *  edge into the dsh packages that provide it. The plugin only reads: a stored
 *  value is written by the backend route that owns the write side. */
export interface CredentialFace {
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>
}

/** Secret config slots per adapter type: `token` is the top-level slot, every
 *  other name is an `extra` key. A type with no entry contributes only its
 *  top-level token — the one slot whose meaning holds for any adapter. */
const SECRET_SLOTS: Record<string, readonly string[]> = {
  telegram: ['token'],
  discord: ['token'],
  weixin: ['token'],
  feishu: ['app_secret', 'encrypt_key', 'verification_token'],
  dingtalk: ['client_secret'],
  wecom: ['secret'],
  qqbot: ['client_secret'],
}

/** The secret slots one adapter type takes, for a caller that has to tell a
 *  real slot from a name no adapter reads. */
export function secretSlotsOf(platform: string): readonly string[] {
  return SECRET_SLOTS[platform] ?? ['token']
}

/** The config an adapter connects with: declared references resolved into the
 *  slots the adapters read. A slot with nothing behind it resolves as absent
 *  rather than fatal — a platform's newer field list declares slots an operator
 *  may legitimately leave empty (one Feishu key is enough), and every adapter
 *  already refuses to start without the settings it actually needs. */
export async function resolveSecrets(
  credentials: CredentialFace | null,
  instanceId: string,
  config: PlatformConfig,
): Promise<PlatformConfig> {
  const refs = Object.entries(config.credentialRefs)
  if (!refs.length) return config
  if (!credentials) throw new Error(`instance "${instanceId}" declares credentials but the seam is unavailable`)
  const resolved: PlatformConfig = { ...config, extra: { ...config.extra } }
  for (const [slot, ref] of refs) {
    const value = (await credentials.resolve(ref))?.value
    if (!value) {
      log.warn({ instance: instanceId, slot }, 'declared credential has no value — resolved as unset')
      continue
    }
    if (slot === 'token') resolved.token = value
    else resolved.extra[slot] = value
  }
  return resolved
}
