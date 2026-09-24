/**
 * The voice registry — which voice ids exist for a provider, and which one a
 * character speaks with. Built-ins ship here as the fallback list; the user's
 * own voices live in `config.json` (`defaults.tts.voices`, keyed by provider),
 * as does the voice each engine speaks with (`defaults.tts.engineVoices`,
 * keyed by engine id). `edge` has no model row to hang a voice on, which is why
 * the engine's voice is config beside the registry rather than provider data.
 */
import { loadConfig } from '@lucky/settings/store.js'

/** Single voice entry. `id` is the provider-side identifier, `name` is the
 *  label the picker renders, and `description` is what that voice sounds like
 *  — carried on the record so a picker can say more than an opaque id. */
export interface Voice {
  id: string
  name: string
  description?: string
}

/** Built-in voices per provider — the list a provider falls back to while the
 *  user has added none of their own. */
export const VOICES_BY_ENGINE: Record<string, readonly Voice[]> = {
  edge: [
    { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓' },
    { id: 'zh-CN-YunxiNeural', name: '云希' },
    { id: 'zh-CN-YunjianNeural', name: '云健' },
    { id: 'zh-CN-XiaoyiNeural', name: '晓伊' },
  ],
  minimax: [
    { id: 'female-shaonv', name: '少女音' },
    { id: 'male-qn-jingying', name: '精英男声' },
  ],
}

/** The provider an engine id belongs to. Engine ids are `edge` or
 *  `"<providerId>/<modelId>"`; voices are keyed by provider, so the model
 *  suffix is stripped. */
export function providerFromEngine(engineId: string): string {
  const i = engineId.indexOf('/')
  return i > 0 ? engineId.slice(0, i) : engineId
}

/** The voices the user added for a provider, or `[]` when they added none. */
export function customVoices(providerId: string): Voice[] {
  return loadConfig().defaults.tts.voices?.[providerId] ?? []
}

/** The list a provider offers: the user's own while they have one, the
 *  built-ins otherwise. */
export function voicesFor(providerId: string): Voice[] {
  const own = customVoices(providerId)
  return own.length > 0 ? own : [...(VOICES_BY_ENGINE[providerId] ?? [])]
}

/** Every provider the registry knows, with the list each one resolves to: the
 *  built-in table's own ids plus whatever the user wrote. Deliberately not the
 *  provider store's ids — `edge` is a built-in engine with no provider row, and
 *  a store-filtered registry would answer an empty library for it. */
export function voicesAll(): Record<string, Voice[]> {
  const ids = new Set([...Object.keys(VOICES_BY_ENGINE), ...Object.keys(loadConfig().defaults.tts.voices ?? {})])
  const out: Record<string, Voice[]> = {}
  for (const id of ids) {
    const list = voicesFor(id)
    if (list.length) out[id] = list
  }
  return out
}

/** The voice an engine speaks with, as stored on its row. Empty when the
 *  engine names none. */
export function engineVoice(engineId: string): string {
  return loadConfig().defaults.tts.engineVoices?.[engineId] ?? ''
}

/**
 * The voice a character speaks with: the persona card's own, else the engine's,
 * else the provider's first built-in. Empty only when nothing names a voice —
 * the caller reports that rather than sending a synthesis nobody can serve.
 */
export function voiceFor(engineId: string, personaVoice?: string): string {
  return personaVoice || engineVoice(engineId) || voicesFor(providerFromEngine(engineId))[0]?.id || ''
}
