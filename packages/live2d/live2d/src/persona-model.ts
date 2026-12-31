/** Persona → installed Live2D model matching. Pure (no filesystem, no Node
 *  builtins) so both hosts share one rule: the model directory a persona
 *  resolves against is its explicit `live2d_model`, else its own id. */
import type { ModelInfo, Persona } from '@lucky/contracts/types.js'

/** The model directory a persona resolves against: its bound `live2d_model`,
 *  else its own id (the empty-value "default" sentinel). Normalized to the
 *  forward-slash ids `listModels` reports. */
export function personaModelId(persona: Pick<Persona, 'id' | 'live2d_model'>): string {
  const bound = persona.live2d_model?.trim()
  const id = bound || persona.id
  return id.trim().replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
}

/** Whether a persona's bound (or id-matched) model is installed. A listed
 *  model at or under that directory matches: `resolveModel` walks the subtree,
 *  so a directory whose nested directory holds the manifest resolves too. */
export function personaHasLive2dModel(
  persona: Pick<Persona, 'id' | 'live2d_model'> | null | undefined,
  models: ReadonlyArray<Pick<ModelInfo, 'id'>>,
): boolean {
  if (!persona) return false
  const wanted = personaModelId(persona)
  if (wanted === '') return false
  return models.some(model => model.id === wanted || model.id.startsWith(`${wanted}/`))
}
