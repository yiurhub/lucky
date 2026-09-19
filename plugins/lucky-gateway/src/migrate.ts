/** Gateway credentials on the dsh credential seam. An instance declares
 *  references (`credentialRefs`: config slot → reference); the values live in
 *  the provider-managed store or the environment and are resolved per connect,
 *  so a rotated token reaches the next connect without a config edit.
 *
 *  A `gateway.json` written before the seam holds plaintext, which the one-time
 *  migration moves into the store and replaces with references. Nothing reads
 *  the plaintext back: the loader has no field for it.
 *
 *  A reference the loader no longer reads — a secret typed into the name field
 *  while that field existed — is rewritten to the derived one, and the value
 *  stored under the old name is carried across, so repairing the name never
 *  costs the operator a re-typed secret. */

import { readGatewayConfigFile, secretRef, writeGatewayConfigDocument } from './config.js'
import logger from './logger.js'
import type { PlatformConfig } from './types.js'
import { errorMessage } from '@lucky/util-core/errors.js'

const log = logger('gateway')

/** Structural view of the dsh credential seam — the plugin holds no package
 *  edge into the dsh packages that provide it. */
export interface CredentialFace {
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>
  set(ref: string, value: string): Promise<void>
  unset?(ref: string): Promise<void>
}

/** Secret config slots per adapter type: `token` is the top-level slot, every
 *  other name is an `extra` key. Non-secret `extra` entries stay in the file.
 *  A type with no entry contributes only its top-level token — the one slot
 *  whose meaning holds for any adapter — so no inline secret is left behind. */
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

/** One instance's inline secrets, as found on disk. */
interface FoundSecret {
  instanceId: string
  slot: string
  value: string
}

/** One slot whose reference has to change because the loader no longer reads
 *  the name the file carries; its value may sit in the store under that name. */
interface MovedRef {
  instanceId: string
  slot: string
  from: string
  to: string
}

/** The converted document plus the secrets its references stand for; `null`
 *  when the file is already in the current shape. */
export interface MigrationPlan {
  document: Record<string, unknown>
  secrets: FoundSecret[]
  moved: MovedRef[]
}

/** Read the pre-instance shape off a raw document: each old platform key
 *  becomes an instance id carrying that platform type, and each inline secret
 *  becomes a reference. An instance that already carries a `platform` is left
 *  alone except for its references, which fall back to the derived name — what
 *  makes a second run a no-op either way. */
export function planSecretMigration(raw: Record<string, unknown> | null): MigrationPlan | null {
  const rawPlatforms = (raw?.platforms ?? null) as Record<string, unknown> | null
  if (!rawPlatforms) return null
  const secrets: FoundSecret[] = []
  const moved: MovedRef[] = []
  let changed = false

  for (const [id, rawEntry] of Object.entries(rawPlatforms)) {
    if (rawEntry === null || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue
    const entry = rawEntry as Record<string, unknown>
    if (typeof entry.platform === 'string') {
      const refs = entry.credential_refs
      if (!refs || typeof refs !== 'object' || Array.isArray(refs)) continue
      for (const [slot, ref] of Object.entries(refs as Record<string, string>)) {
        const to = secretRef(id, slot)
        if (ref === to) continue;
        (refs as Record<string, string>)[slot] = to
        moved.push({ instanceId: id, slot, from: ref, to })
        changed = true
      }
      continue
    }
    const rawExtra = entry.extra
    const extra = rawExtra !== null && typeof rawExtra === 'object' ? (rawExtra as Record<string, unknown>) : {}
    const rawRefs = entry.credential_refs
    const credentialRefs: Record<string, string> =
      rawRefs !== null && typeof rawRefs === 'object' ? { ...(rawRefs as Record<string, string>) } : {}
    for (const slot of SECRET_SLOTS[id] ?? ['token']) {
      const value = slot === 'token' ? (entry.token ?? extra.token) : extra[slot]
      if (typeof value !== 'string' || !value) continue
      credentialRefs[slot] = secretRef(id, slot)
      secrets.push({ instanceId: id, slot, value })
      if (slot === 'token') {
        delete entry.token
        delete extra.token
      } else Reflect.deleteProperty(extra, slot)
    }
    entry.platform = id
    entry.credential_refs = credentialRefs
    entry.extra = extra
    changed = true
  }
  return changed ? { document: { ...raw, platforms: rawPlatforms }, secrets, moved } : null
}

/** Run the one-time conversion. Returns the plan it applied, or null when the
 *  file was already current. A reference that can be stored, or that the
 *  environment already supplies the same value for, is satisfied; anything
 *  else aborts before the document is written, so no bot loses its token. A
 *  moved reference carries its value across the same way, so a repaired name
 *  never costs an operator the secret they already stored. */
export async function migrateGatewaySecrets(credentials: CredentialFace | null): Promise<MigrationPlan | null> {
  const plan = planSecretMigration(await readGatewayConfigFile())
  if (!plan) return null
  if (!credentials) throw new Error('gateway.json holds credentials but the credential seam is unavailable')
  for (const { slot, instanceId, value } of plan.secrets) {
    const ref = secretRef(instanceId, slot)
    try {
      await credentials.set(ref, value)
    } catch (e) {
      const resolved = await credentials.resolve(ref).catch(() => undefined)
      if (resolved?.value !== value) {
        throw new Error(`cannot move gateway secret ${instanceId}/${slot} to "${ref}": ${errorMessage(e)}`, {
          cause: e,
        })
      }
    }
  }
  for (const { instanceId, slot, from, to } of plan.moved) {
    if ((await credentials.resolve(to))?.value) continue
    const stored = await credentials.resolve(from)
    // Nothing behind the old name: the slot stays unset rather than inventing
    // a value for a reference that never held one.
    if (!stored?.value) continue
    await credentials.set(to, stored.value)
    // A name that IS the secret addresses nothing else, so it goes with its
    // value; a name a person chose may be used elsewhere and is left alone.
    if (from === stored.value) await credentials.unset?.(from).catch(() => undefined)
    log.info({ instance: instanceId, slot }, 'credential value moved to its derived reference')
  }
  await writeGatewayConfigDocument(plan.document)
  return plan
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
