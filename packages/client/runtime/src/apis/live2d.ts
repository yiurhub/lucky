import type { Live2DModelResources, ModelInfo } from '@lucky/contracts/types.js'
import { getApiBaseUrl } from './base'
import { restGet } from './rest'

/** List the Live2D model directories the backend finds under ~/.lucky/live2d/.
 *  Used by the persona modal's Live2D-model dropdown so the option list comes
 *  from the backend (single owner of the on-disk model tree), not the
 *  Electron main process's local IPC. Empty list on any failure — the
 *  dropdown just shows its default option. */
export async function listLive2dModels(): Promise<ModelInfo[]> {
  const base = await getApiBaseUrl()
  try {
    const res = await fetch(`${base}/api/v1/live2d/models`)
    if (!res.ok) throw new Error(`live2d models ${res.status}`)
    const body = (await res.json()) as { models?: ModelInfo[] }
    return body.models ?? []
  } catch {
    return []
  }
}

/** The prompt the pet session runs under, read through the backend from the
 *  dsh settings namespace the lucky-persona plugin renders. Throws the
 *  backend's message when that seam is unreachable — an unknown prompt must
 *  not read as an empty one. */
export async function getLive2dPrompt(): Promise<string> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/live2d/prompt`)
  const body = (await res.json().catch(() => ({}))) as { prompt?: string; error?: string }
  if (!res.ok) throw new Error(body.error ?? `live2d prompt ${res.status}`)
  return body.prompt ?? ''
}

/** Persist that prompt; an empty string clears it (the section then renders
 *  nothing). Returns what the backend stored. */
export async function setLive2dPrompt(prompt: string): Promise<string> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/live2d/prompt`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt }),
  })
  const body = (await res.json().catch(() => ({}))) as { prompt?: string; error?: string }
  if (!res.ok) throw new Error(body.error ?? `live2d prompt ${res.status}`)
  return body.prompt ?? ''
}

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
