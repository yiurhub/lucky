import type { Live2DModelResources, ModelInfo } from '@lucky/contracts/types.js'
import { localLive2dBase, localModelUrl } from './local-live2d'
import { getBackendUrl } from './base'
import { invoke, invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'

/** List the Live2D model directories the backend finds under ~/.lucky/live2d/.
 *  Used by the persona modal's Live2D-model dropdown so the option list comes
 *  from the backend (single owner of the on-disk model tree), not the
 *  Electron main process's local IPC. Empty list on any failure — the
 *  dropdown just shows its default option. */
export async function listLive2dModels(): Promise<ModelInfo[]> {
  const body = await invokeOrNull<{ models?: ModelInfo[] }>('live2d.listModels')
  return body?.models ?? []
}

/** dsh's user-global instructions text (`$DSH_HOME/AGENTS.md`), read through
 *  the backend. Throws the backend's message rather than reporting an
 *  unreadable file as an empty prompt. */
export async function getLive2dPrompt(): Promise<string> {
  const body = await invoke<{ prompt?: string }>('live2d.getPrompt')
  return body.prompt ?? ''
}

/** Persist that text; an empty string clears the file (dsh then renders no
 *  instructions). Returns what the backend stored. */
export async function setLive2dPrompt(prompt: string): Promise<string> {
  const body = await invoke<{ prompt?: string }>('live2d.setPrompt', { prompt })
  return body.prompt ?? ''
}

/** A model resolved to a loadable manifest URL plus its motion / expression /
 *  part vocabulary. `id` is a directory name or path under the model root —
 *  the persona's `live2d_model`, or an unsaved value from the editor. */
type ResolvedModel = { url: string; resources: Live2DModelResources } | null
const modelMemo = new Map<string, { at: number; value: Promise<ResolvedModel> }>()
const MODEL_MEMO_MS = 30_000

export async function live2dModel(
  id: string,
  options: { resources?: boolean } = {},
): Promise<ResolvedModel> {
  const withResources = options.resources !== false
  const key = `${id}|${withResources ? '1' : '0'}`
  const now = Date.now()
  const hit = modelMemo.get(key)
  if (hit !== undefined && now - hit.at < MODEL_MEMO_MS) return await hit.value
  const value = (async (): Promise<ResolvedModel> => {
    const r = await invokeOrNull<{ url: string; resources?: Live2DModelResources }>(
      'live2d.model',
      { id, resources: withResources },
    )
    // The route answers with a path so the client decides its own origin — the
    // same document that serves it is the one the backend runs on. When this
    // host serves the model tree itself, the path is re-rooted onto loopback
    // and only the vocabulary still comes from the backend.
    if (r === null) return null
    const local = localLive2dBase()
    const url = local === null
      ? `${await getBackendUrl()}${r.url}`
      : localModelUrl(local, id, r.url)
    return { url, resources: r.resources ?? { motions: [], expressions: [], parts: [] } }
  })()
  modelMemo.set(key, { at: now, value })
  value.catch(() => { modelMemo.delete(key) })
  return await value
}


/** The stage only needs the manifest URL; asking for the vocabulary costs an
 *  extra manifest read on the first-paint path. */
export async function live2dModelUrl(id: string): Promise<string | null> {
  const resolved = await live2dModel(id, { resources: false })
  if (resolved !== null) void fetch(resolved.url).catch(() => undefined)
  return resolved?.url ?? null
}


/** Publish a motion/expression intent to the backend bus; the pet window is
 *  the one executor, so no window-to-window IPC is involved. */
export async function dispatchLive2D(payload: {
  kind: 'motion' | 'expression'
  name: string
  index?: number
  file?: string
  mode?: 'replace' | 'stack'
}): Promise<boolean> {
  const r = await invokeEnvelope('live2d.dispatch', { ...payload })
  return r.ok
}
