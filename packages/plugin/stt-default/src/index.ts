/** Lucky's builtin STT provider plugin — the offline sherpa-onnx recognizer
 *  and its model catalog. `@lucky/stt` is only the provider seam: this plugin
 *  registers the default provider inside its Cordis `apply(ctx)` with
 *  `ctx.effect`. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/stt'
import { sherpaSTTProvider } from './sherpa.js'

export const name = '@lucky/stt-default'
export const inject = ['stt'] as const

export { sherpaSTTProvider } from './sherpa.js'
export {
  STT_MODELS,
  STT_MODEL_DEFAULT_ID,
  HF_MIRROR_HOST,
  hfMirrorUrl,
  resolveSTTModel,
  type STTModelFile,
  type STTModelSpec,
} from './catalog.js'
export { friendlyError } from './sherpa.js'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.stt.register(sherpaSTTProvider))
}
