/** The local Live2D model origin, when the host serves one.
 *
 *  The backend owns *which* manifest a model id resolves to, but the bytes
 *  themselves already live on the machine running the desktop shell. A shell
 *  pointed at a remote backend used to stream the moc3 and three 4K textures
 *  back over that link, which is where a minute of black stage came from on a
 *  thin uplink; the shell now serves the same tree over loopback and publishes
 *  its origin here.
 *
 *  Set by the desktop preload (`window.__luckyLive2dLocal`). A browser tab has
 *  no such global and takes the backend URL unchanged; so does a desktop shell
 *  whose machine has no model tree to serve. There is no setting to opt out:
 *  loopback is strictly faster than the same bytes over the wire, and the tree
 *  is the one the backend reads anyway. */

declare global {
  interface Window {
    __luckyLive2dLocal?: string
  }
}

let cached: string | null | undefined

/** The loopback origin without a trailing slash, or null to use the backend. */
export function localLive2dBase(): string | null {
  if (cached !== undefined) return cached
  const injected = typeof window === 'undefined' ? undefined : window.__luckyLive2dLocal
  cached = typeof injected === 'string' && injected !== '' ? injected.replace(/\/+$/u, '') : null
  return cached
}

/** Test/relaunch seam: the host may switch sources without a page reload. */
export function resetLocalLive2dBase(): void {
  cached = undefined
}

/** Map a backend `/api/v1/live2d/files/<modelId>/<file>` path onto the local
 *  tree, keeping the file name the backend resolved — its answer is the
 *  authority on which manifest inside the directory to load. Any other shape
 *  keeps the backend URL. */
export function localModelUrl(localBase: string, id: string, backendUrl: string): string {
  const marker = '/files/'
  const at = backendUrl.indexOf(marker)
  if (at < 0) return backendUrl
  const parts = backendUrl.slice(at + marker.length).split('/')
  // The id encodes its own slashes (`sese/model`), so exactly that many leading
  // segments belong to it and the rest is the file inside the directory.
  const file = parts.slice(id.split('/').length).join('/')
  if (file === '') return backendUrl
  return `${localBase}/${id}/${file}`
}
