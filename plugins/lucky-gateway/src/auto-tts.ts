/**
 * Auto-TTS — a voice message answered with a voice message. Hermes
 * `gateway/platforms/base.py:4038` `_wants_auto_tts` (the gate) and `:4015`
 * `_synthesize_auto_tts` (the synthesis), which hermes backs with its own TTS
 * tool; the voice stack here is lucky's own: the active engine from
 * `config.defaults.tts.primary`, the speaking voice from the instance
 * session's persona card, and `@lucky/tts` for the synthesis. The gateway
 * invents no voice implementation of its own.
 */
import { errorMessage } from '@lucky/util-core/errors.js'
import { loadConfig } from '@lucky/settings/store.js'
import { getSessionPersona } from '@lucky/persona'
import { ttsService } from '@lucky/tts'
import logger from './logger.js'

const log = logger('gateway:tts')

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

/**
 * Synthesize one reply as speech through lucky's TTS service. Undefined — the
 * caller then delivers the text as usual — when no engine is configured, the
 * persona carries no voice, the text says nothing once spoken, or synthesis
 * fails; a missing voice never costs the user their answer.
 */
export async function synthesizeVoice(text: string, sessionId: string): Promise<Buffer | undefined> {
  try {
    const engineId = loadConfig().defaults.tts.primary
    if (!engineId) return undefined
    const voice = (await getSessionPersona(sessionId)).voice
    if (!voice) return undefined
    const spoken = prepareSpokenText(text)
    if (!spoken) return undefined
    const stream = await ttsService.synthesize(engineId, { text: spoken, voice })
    const bytes = Buffer.from(await new Response(stream).arrayBuffer())
    return bytes.length ? bytes : undefined
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'auto-tts synthesis failed — the reply goes out as text')
    return undefined
  }
}
