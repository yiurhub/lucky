/**
 * Voice delivery — the resolution spoken audio goes through: the gateway's
 * auto-TTS leg, for both its voice replies and the `/voice` modes, and the
 * TTS route the client's own playback posts to. Hermes
 * `gateway/platforms/base.py:4015` `_synthesize_auto_tts` is the original; the
 * voice stack here is lucky's own — the session's persona card carries both
 * halves of *how that character sounds* (its `ttsVoice`, and the `ttsEngine` it
 * speaks through, falling back to `config.defaults.tts.primary`; a card whose
 * `voice` is prose about how the character talks is the prompt's business, not
 * this one's) — and this package's registry for the synthesis. No caller
 * invents a voice implementation of its own.
 */
import { errorMessage } from '@lucky/util-core/errors.js'
import createLogger from '@lucky/util-core/logger.js'
import { loadConfig } from '@lucky/settings/store.js'
import type { Persona } from '@lucky/settings'
import { getSessionPersona } from '@lucky/persona'
import { ttsService } from './index.js'
import { voiceFor } from './voices.js'

const log = createLogger('tts')

/**
 * Hermes `prepare_tts_text` (base.py:3007): chat markdown → a spoken script.
 * Hermes delegates to its own normalizer and falls back to this strip when
 * that fails; the strip is what ships here, so a fenced block or an emphasis
 * marker is never read out loud.
 */
export function prepareSpokenText(text: string): string {
  return text
    .replace(/<think[\s>][\s\S]*?<\/think>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The engine a character speaks through: its card's `ttsEngine` while that
 *  engine is still registered, else the global `defaults.tts.primary` — a card
 *  naming an engine somebody deleted sounds wrong-engine rather than silent. */
export function engineForPersona(persona: Persona): string {
  const own = persona.ttsEngine && ttsService.getEngine(persona.ttsEngine) ? persona.ttsEngine : ''
  return own || loadConfig().defaults.tts.primary
}

/**
 * Synthesize one reply as speech through lucky's TTS service. Undefined — the
 * caller then delivers the text as usual — when no engine is configured, no
 * voice resolves, the text says nothing once spoken, or synthesis fails; a
 * missing voice never costs the user their answer. `speed` is the per-call
 * rate override, clamped to hermes' 0.25-4.0 band.
 */
export async function synthesizeVoice(text: string, sessionId: string, speed?: number): Promise<Buffer | undefined> {
  try {
    // The character card carries the whole voice: which engine it speaks
    // through (its own, else the global active one) and the voice id.
    const persona = await getSessionPersona(sessionId)
    const engineId = engineForPersona(persona)
    if (!engineId) return undefined
    const voice = voiceFor(engineId, persona.ttsVoice)
    if (!voice) return undefined
    const spoken = prepareSpokenText(text)
    if (!spoken) return undefined
    const rate = speed === undefined ? undefined : Math.max(0.25, Math.min(4, speed))
    const stream = await ttsService.synthesize(engineId, {
      text: spoken,
      voice,
      ...(rate === undefined ? {} : { speed: rate }),
    })
    const bytes = Buffer.from(await new Response(stream).arrayBuffer())
    // No audio at all is a synthesis outcome, not a throw: the reply silently
    // goes out as text, so the log is the only place it is visible.
    if (!bytes.length) {
      log.warn({ engineId, voice, chars: spoken.length }, 'voice synthesis returned no audio')
      return undefined
    }
    return bytes
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'voice synthesis failed')
    return undefined
  }
}
