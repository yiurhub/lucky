/** Gateway configuration load/save — Hermes `gateway/config.py`
 *  `load_gateway_config` / `save_config` parity. lucky stores the gateway
 *  config at `~/.lucky/gateway.json` (camelCase JSON, lucky convention; the
 *  field semantics + Platform values are verbatim from Hermes so a config is
 *  portable with a key-rename). Hot-reloaded on file mtime change.
 *
 *  Secrets never live here: an instance carries credential *references*, which
 *  the adapter resolves through the dsh credential store at connect. */
import { readFile, writeFile, mkdir, access, rename, rm } from 'fs/promises'
import { join } from 'path'
import { getLuckyDir } from '@lucky/home-paths'
import { defaultGatewayConfig, type GatewayConfig, type PlatformConfig, type VoiceMode } from './types.js'
import { notifyGatewayActivity } from './logger.js'

// Lucky home — same fixed constant the backend uses (~/.lucky).
const LUCKY_DIR = getLuckyDir()

const GATEWAY_CONFIG_FILE = join(LUCKY_DIR, 'gateway.json')

/** A positive whole number, or undefined. A park deadline read from a hand
 *  edit must not become `NaN`/0/negative and park a turn forever. */
export function coercePositiveInt(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : NaN
  if (!Number.isFinite(n) || n <= 0) return undefined
  return Math.floor(n)
}

/** The park deadline one instance's relay uses: `defaultMs` unless the
 *  instance names its own — an unset or unusable value must never mean "wait
 *  forever", which is the one answer that strands a turn overnight. */
export function parkTimeoutMs(config: GatewayConfig, instanceId: string, defaultMs: number): number {
  const minutes = config.platforms[instanceId]?.parkTimeoutMinutes
  return minutes === undefined ? defaultMs : minutes * 60_000
}

/** Whether a value is one of the three voice modes (Hermes `_VOICE_MODES`). */
export function isVoiceMode(v: unknown): v is VoiceMode {
  return v === 'off' || v === 'voice_only' || v === 'all'
}

/** The per-chat voice modes of one instance entry, dropping entries a hand
 *  edit left unusable — the whole map is optional, so an entry without one
 *  simply keeps following `auto_tts`. */
function voiceModesOf(raw: unknown): { voiceModes?: Record<string, VoiceMode> } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const modes: Record<string, VoiceMode> = {}
  for (const [chatId, mode] of Object.entries(raw as Record<string, unknown>)) {
    if (isVoiceMode(mode)) modes[chatId] = mode
  }
  return Object.keys(modes).length ? { voiceModes: modes } : {}
}

function coerceBool(v: unknown, def: boolean): boolean {
  if (v === true || v === false) return v
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (['true', '1', 'yes', 'on'].includes(s)) return true
    if (['false', '0', 'no', 'off'].includes(s)) return false
  }
  return def
}

/** Reference name for one instance's secret slot. The fixed prefix carries the
 *  leading letter, so the result is in the seam's grammar by construction. */
export function secretRef(instanceId: string, slot: string): string {
  return `LUCKY_GATEWAY_${instanceId}_${slot}`.replace(/\W/g, '_').toUpperCase()
}

/** One instance's credential references. The keys of `credential_refs` say
 *  which secret slots the instance takes; each slot's name is the derived one,
 *  because a stored value is never a reference — an arbitrary name resolves
 *  nowhere, and a secret typed into that field must not survive as one. The
 *  seam's environment layer still answers to the same derived name. */
export function credentialRefsOf(instanceId: string, raw: unknown): Record<string, string> {
  const slots = Object.keys(raw !== null && typeof raw === 'object' ? raw : {})
  return Object.fromEntries(slots.map(slot => [slot, secretRef(instanceId, slot)]))
}

/** Parse one instance entry (config.py:660 from_dict). `platform` is required:
 *  an entry without it is a pre-instance file, which the migration converts
 *  before this ever runs. */
export function platformConfigFromDict(id: string, data: Record<string, unknown>): PlatformConfig {
  const extra = data.extra !== null && typeof data.extra === 'object' ? (data.extra as Record<string, unknown>) : {}
  const platform = data.platform
  if (typeof platform !== 'string' || !platform) {
    throw new Error(`gateway instance "${id}" has no platform — run the gateway config migration`)
  }
  return {
    platform,
    enabled: coerceBool(data.enabled, false),
    ...(typeof data.session_id === 'string' && data.session_id ? { sessionId: data.session_id } : {}),
    ...(typeof data.last_chat_id === 'string' && data.last_chat_id ? { lastChatId: data.last_chat_id } : {}),
    credentialRefs: credentialRefsOf(id, data.credential_refs),
    homeChannel: data.home_channel as PlatformConfig['homeChannel'],
    replyToMode: (data.reply_to_mode as PlatformConfig['replyToMode'] | undefined) ?? 'first',
    gatewayRestartNotification: coerceBool(
      data.gateway_restart_notification ?? extra.gateway_restart_notification,
      false,
    ),
    // Minutes; anything that is not a positive number is "unset" so the
    // transport default applies rather than a park that never expires.
    parkTimeoutMinutes: coercePositiveInt(data.park_timeout_minutes ?? extra.park_timeout_minutes),
    autoTts: coerceBool(data.auto_tts ?? extra.auto_tts, false),
    typingIndicator: coerceBool(data.typing_indicator ?? extra.typing_indicator, true),
    // Both on by default, as hermes' gateway has them (config.py:595).
    sttEnabled: coerceBool(data.stt_enabled ?? extra.stt_enabled, true),
    sttEchoTranscripts: coerceBool(data.stt_echo_transcripts ?? extra.stt_echo_transcripts, true),
    // Per-chat modes (Hermes `_voice_mode`). An entry with an unknown mode is
    // dropped rather than read as `off`: a hand edit must not silently disable
    // replies the operator had turned on.
    ...voiceModesOf(data.voice_modes ?? extra.voice_modes),
    extra,
  }
}

/** Load the gateway config (or defaults when absent). A malformed entry throws
 *  — a gateway that would silently run with the wrong shape is worse than one
 *  that refuses to start. */
export async function loadGatewayConfig(): Promise<GatewayConfig> {
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(await readFile(GATEWAY_CONFIG_FILE, 'utf-8')) as Record<string, unknown>
  } catch {
    return defaultGatewayConfig()
  }
  const platforms: GatewayConfig['platforms'] = {}
  const rawPlatforms = (raw.platforms ?? {}) as Record<string, unknown>
  for (const [id, pcfg] of Object.entries(rawPlatforms)) {
    if (pcfg !== null && typeof pcfg === 'object' && !Array.isArray(pcfg)) {
      platforms[id] = platformConfigFromDict(id, pcfg as Record<string, unknown>)
    }
  }
  return {
    platforms,
    sessionReset: { ...defaultGatewayConfig().sessionReset, ...((raw.session_reset ?? {})) },
  }
}

/** Serialize document writes. Every mutator reads the file, edits and writes
 *  it back asynchronously; without a queue two concurrent writers (the
 *  first-message session bind beside the last-chat write) read the same old
 *  bytes and the later write drops the other's field. */
let writeTail: Promise<unknown> = Promise.resolve()

/** Persist the on-disk document verbatim through the serialized queue. The
 *  disk dialect is snake_case; callers that hold a parsed `GatewayConfig`
 *  write its disk form instead. */
export function writeGatewayConfigDocument(doc: Record<string, unknown>): Promise<void> {
  const run = writeTail.then(() => writeGatewayConfigFile(doc))
  writeTail = run.then(() => undefined, () => undefined)
  return run
}

export interface GatewayConfigMutation<T> {
  /** Next document to persist; omitted when the mutation only answered. */
  doc?: Record<string, unknown>
  value: T
}

/** One serialized read-modify-write transaction on the raw gateway document.
 *  Returning the next document persists it (atomically); omitting it leaves
 *  the file untouched. */
export function mutateGatewayConfigDocument<T>(
  mutate: (doc: Record<string, unknown>) => GatewayConfigMutation<T>,
): Promise<T> {
  const run = writeTail.then(async () => {
    const doc = (await readGatewayConfigFile()) ?? {}
    const result = mutate(doc)
    if (result.doc !== undefined) await writeGatewayConfigFile(result.doc)
    return result.value
  })
  writeTail = run.then(() => undefined, () => undefined)
  return run
}

/** Atomic write (temp + rename, transient Windows lock retry): a crash or
 *  concurrent read never sees a half-written document. */
async function writeGatewayConfigFile(doc: Record<string, unknown>): Promise<void> {
  await mkdir(LUCKY_DIR, { recursive: true })
  const tmp = `${GATEWAY_CONFIG_FILE}.tmp.${process.pid}`
  try {
    await writeFile(tmp, JSON.stringify(doc, null, 2))
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, GATEWAY_CONFIG_FILE)
        break
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? ''
        if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw e
        await new Promise(resolve => setTimeout(resolve, 25 << attempt))
      }
    }
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
  notifyGatewayActivity()
}

/** Raw on-disk document, or null when absent/unreadable. The migration path
 *  reads this instead of the parsed config so it can see the pre-instance
 *  shape the parser refuses. */
export async function readGatewayConfigFile(): Promise<Record<string, unknown> | null> {
  try {
    const raw = JSON.parse(await readFile(GATEWAY_CONFIG_FILE, 'utf-8')) as unknown
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Whether a gateway config exists on disk (gate for initGateway). */
export async function gatewayConfigExists(): Promise<boolean> {
  try {
    await access(GATEWAY_CONFIG_FILE)
    return true
  } catch {
    return false
  }
}
