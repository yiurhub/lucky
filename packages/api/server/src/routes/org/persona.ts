/** Persona HTTP route — the stored avatar PNG bytes. The persona JSON
 *  endpoints live on the provider RPC surface; an <img> needs a document URL,
 *  so the image bytes stay served here. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'
import { sendBytes, sendEmpty, sendJson, type HttpContext, type HttpRoute } from '@lucky/api-server/http.js'

const PERSONAS_DIR = join(getLuckyDir(), 'characters')

/** Serve the persona's avatar image (PNG). */
async function serveAvatar(ctx: HttpContext): Promise<void> {
  const id = ctx.params.id
  if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) {
    sendJson(ctx.res, 400, { error: 'Invalid id' })
    return
  }
  try {
    const buf = await readFile(join(PERSONAS_DIR, id, 'avatar.png'))
    // The client stamps the avatar URL with the file's mtime (?v=...), so a
    // versioned URL is immutable and cached forever; a bare URL revalidates.
    const cache = ctx.url.searchParams.has('v')
      ? 'private, max-age=31536000, immutable'
      : 'no-cache'
    sendBytes(ctx.res, 200, new Uint8Array(buf), { 'Content-Type': 'image/png', 'Cache-Control': cache })
  } catch {
    sendEmpty(ctx.res, 404)
  }
}

export const personaRoutes: HttpRoute[] = [
  { method: 'GET', path: '/media/personas/:id/avatar', handler: serveAvatar },
]
