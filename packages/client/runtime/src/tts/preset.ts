/** Resolve the active preset body into a flat config object the
 *  /api/v1/tts request can carry. Lifts nested voice_setting
 *  (voice_id / speed / vol / pitch) to top level so the backend's flat
 *  schema picks them up; the rest of the preset rides along.
 *  Voice priority: preset.voice → literal body.voice_setting.voice_id
 *  (`:voice` is a template placeholder) → persona override →
 *  TTS_DEFAULTS.ttsVoice. */
import { getPitch, getSpeed, getVoiceId, getVolume, type TtsPreset } from '@lucky/contracts/types.js'
import { TTS_DEFAULTS } from '@lucky/client-runtime/core/config.js'

export function resolvePreset(preset: TtsPreset, fallbackVoice?: string): Record<string, unknown> | null {
  const body = getVoiceId(preset.body)
  const voice = preset.voice || (body && body !== ':voice' ? body : '') || fallbackVoice || TTS_DEFAULTS.ttsVoice
  if (!voice) return null
  return {
    ...preset.body,
    voice,
    speed: getSpeed(preset.body),
    volume: getVolume(preset.body),
    pitch: getPitch(preset.body),
  }
}
