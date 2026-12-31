/** Lucky's builtin TTS provider plugin — the Edge and generic HTTP channels.
 *  `@lucky/tts` is only the provider seam: it resolves engines from JSON
 *  descriptors and plugin discovery, and this plugin supplies both default
 *  implementations and their built-in voice tables, registered through the
 *  seam inside its Cordis `apply(ctx)` with `ctx.effect`. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/tts'
import { edgeTtsProvider } from './edge.js'
import { httpTtsProvider } from './http.js'
import { TTS_DEFAULT_VOICES } from './voices.js'

export const name = '@lucky/tts-default'
export const inject = ['tts'] as const

export { edgeTtsProvider } from './edge.js'
export { httpTtsProvider, hexToBytes, type HttpTTSEngineOptions, type HttpTtsResponse } from './http.js'
export { substituteTemplate, type TemplateVars } from '@lucky/tts/template.js'
export { TTS_DEFAULT_VOICES } from './voices.js'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.tts.register(edgeTtsProvider))
  ctx.effect(() => ctx.tts.register(httpTtsProvider))
  for (const [providerId, voices] of Object.entries(TTS_DEFAULT_VOICES)) {
    ctx.effect(() => ctx.tts.registerVoices(providerId, voices))
  }
}
