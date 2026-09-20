// Model APIs — the Live2D model the stage loads, and the LLM catalog the model
// pickers list. (The model *list* lives in `./live2d`, with the other live2d
// routes.)
import type { Live2DModelResources } from '@lucky/contracts/types.js'
import { getApiBaseUrl } from './base'
import { restGet } from './rest'

/** A model resolved to a loadable manifest URL plus its motion / expression /
 *  part vocabulary. `id` is a directory name or path under the model root —
 *  the persona's `live2d_model`, or an unsaved value from the editor. */
export async function live2dModel(
  id: string,
): Promise<{ url: string; resources: Live2DModelResources } | null> {
  const r = await restGet<{ url: string; resources: Live2DModelResources }>(
    `/api/v1/live2d/model?id=${encodeURIComponent(id)}`,
  )
  // The route answers with a path so the client decides its own origin — the
  // same document that serves it is the one the backend runs on.
  return r === null ? null : { url: `${await getApiBaseUrl()}${r.url}`, resources: r.resources }
}

/** The LLM catalog — every model the configured providers expose. */
export async function listLlmModels(): Promise<
  { id: string; provider: string; contextWindow: number; maxTokens: number; displayName?: string }[]
> {
  const r = await restGet<{
    models: { id: string; provider: string; contextWindow: number; maxTokens: number; displayName?: string }[]
  }>('/api/v1/models')
  return r?.models ?? []
}
