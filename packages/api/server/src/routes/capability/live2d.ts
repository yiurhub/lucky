/** Live2D model file serving. The metadata reads (models, model info, prompt,
 *  dispatch) ride the RPC surface; only the model tree's bytes stay HTTP. */

import { extname } from 'node:path'
import { readModelFile, resolveModel } from '@lucky/live2d/models.js'
import { sendBytes, sendEmpty, type HttpContext, type HttpRoute } from '@lucky/api-server/http.js'

/** Extension to content type for the model tree: a Cubism model is manifests
 *  and textures, everything else is binary. */
const MIME: Readonly<Record<string, string>> = {
  '.json': 'application/json; charset=utf-8',
  '.moc3': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
}

/** One file out of a model directory — the manifest, its textures, motions and
 *  expressions. Path-shaped, not query-shaped: a Cubism manifest names its
 *  textures and motions relative to itself, so the loader resolves them against
 *  this URL's directory and the layout has to be the real one.
 *
 *  The model id may itself contain slashes, so the longest prefix that resolves
 *  as a model names it and the remainder is the file inside. */
async function serveLive2dFile(ctx: HttpContext): Promise<void> {
  let rest: string
  try {
    rest = decodeURIComponent(ctx.params['*'] ?? '')
  } catch {
    sendEmpty(ctx.res, 404)
    return
  }
  const parts = rest.split('/')
  for (let i = parts.length - 1; i > 0; i--) {
    const id = parts.slice(0, i).join('/')
    if ((await resolveModel(id)) === null) continue
    const path = parts.slice(i).join('/')
    const body = await readModelFile(id, path)
    if (body === null) {
      sendEmpty(ctx.res, 404)
      return
    }
    sendBytes(ctx.res, 200, new Uint8Array(body), {
      'Content-Type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream',
      // Model files are content-addressed by their directory path and do not
      // change while a stage is loading; let the renderer cache them across
      // reopens instead of refetching textures and motions every mount.
      'Cache-Control': 'public, max-age=31536000, immutable',
    })
    return
  }
  sendEmpty(ctx.res, 404)
}

export const live2dRoutes: HttpRoute[] = [
  { method: 'GET', path: '/media/live2d/files/*', handler: serveLive2dFile },
]
