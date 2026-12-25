/** The web application document — the built `@lucky/web` tree, served by the
 *  backend itself so the page, its static assets and the RPC socket share one
 *  origin. Mounted last, after every API route: an unmatched path is the
 *  document's, not the API's. */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { sendBytes, sendEmpty, sendText, type HttpContext, type HttpRoute } from '@lucky/api-server/http.js'

/** Extension → content type, for the kinds vite emits plus the `public/` files
 *  copied beside them. Anything else is served as an opaque download. */
const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
}

/** Paths the API owns. A miss under these is a 404, never the SPA's index. */
const RESERVED = ['/api/', '/favicon.ico']

/** The built web tree. Resolved from the app package manifest rather than
 *  configured: the same fact in a workspace run and in the staged backend. */
export function webDistRoot(): string {
  const require = createRequire(import.meta.url)
  return join(dirname(require.resolve('@lucky/web/package.json')), 'dist')
}

async function serveWebDocument(ctx: HttpContext): Promise<void> {
  let pathname: string
  try {
    pathname = decodeURIComponent(ctx.url.pathname)
  } catch {
    sendEmpty(ctx.res, 404)
    return
  }
  if (RESERVED.some(prefix => pathname.startsWith(prefix))) {
    sendEmpty(ctx.res, 404)
    return
  }

  const root = resolve(webDistRoot())
  const target = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname))
  // `resolve` normalizes `..` away, so containment is a prefix test on the
  // resolved root — a traversal never reaches this read.
  if (!target.startsWith(root + sep)) {
    sendEmpty(ctx.res, 404)
    return
  }
  const file = await readFile(target).catch(() => null)
  if (file !== null) {
    // Vite's hashed build assets never change under one name; the entry
    // documents revalidate so a rebuild is picked up at once.
    const asset = pathname.startsWith('/assets/')
    sendBytes(ctx.res, 200, new Uint8Array(file), {
      'Content-Type': MIME[extname(target)] ?? 'application/octet-stream',
      'Cache-Control': asset ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    return
  }
  // No SPA fallback: the app is MPA (`?window=` picks the document), so a path
  // with no file behind it is a miss, not a client route.
  if (pathname !== '/') {
    sendEmpty(ctx.res, 404)
    return
  }
  sendText(ctx.res, 503, `lucky web: no built web application at ${root} — run \`pnpm build:web\`.\n`)
}

export const webRoutes: HttpRoute[] = [
  { method: 'GET', path: '*', handler: serveWebDocument },
]
