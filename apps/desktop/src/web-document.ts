/** The application document: the built `@lucky/web` tree served to every window
 *  over the `lucky-app` scheme, plus the URL each window loads.
 *
 *  The scheme is what dsh's desktop uses in place of `file://`: a standard,
 *  secure origin the app owns, so its storage and CSP are the app's rather than
 *  a `file://` document's. The API is reached at an absolute URL (`apiBaseUrl`)
 *  from either origin, so nothing here forwards requests. */
import { readFile } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { app, protocol } from 'electron'
import log from './log.js'

/** The scheme every window's document comes from. */
export const APP_SCHEME = 'lucky-app'
const APP_HOST = 'app'

/** Extension → content type, for the kinds vite emits plus the `public/` files
 *  copied beside them. */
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

/** The built web tree by install shape: the staged backend closure when
 *  packaged (the same copy the backend serves), the sibling app in dev. */
export function webDistRoot(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, 'backend', 'node_modules', '@lucky', 'web', 'dist')
  }
  return join(app.getAppPath(), '..', 'web', 'dist')
}

/** The document URL for one window. In dev the web app's own vite server is the
 *  document; a packaged run serves the built tree over the app scheme. `entry`
 *  names a dedicated document (ask.html / approval.html); without one the
 *  shared index.html answers, picked apart by its query. */
export function appUrl(query: Record<string, string>, entry?: string): string {
  const search = new URLSearchParams(query).toString()
  const suffix = `${entry ?? ''}${search === '' ? '' : `?${search}`}`
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) return `${devUrl}/${suffix}`
  return `${APP_SCHEME}://${APP_HOST}/${suffix}`
}

/** Register the app scheme and its handler. Must run after `app` is ready. */
export function registerAppProtocol(): void {
  protocol.handle(APP_SCHEME, request => serveAppDocument(request))
  log.info(`[app-protocol] ${APP_SCHEME}://${APP_HOST}/ → ${webDistRoot()}`)
}

/** Serve one request from the built web tree. No injection: the client reads
 *  the backend's address from the host it is already talking to — the preload's
 *  settings bridge here, its own origin in a browser. */
async function serveAppDocument(request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (url.hostname !== APP_HOST) return new Response(null, { status: 404 })
  const root = resolve(webDistRoot())
  const target = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname))
  // `resolve` normalizes `..` away, so containment is a prefix test on the
  // resolved root — a traversal never reaches this read.
  if (!target.startsWith(root + sep)) return new Response(null, { status: 403 })
  const body = await readFile(target).catch(() => null)
  if (body === null) return new Response(null, { status: 404 })
  return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), {
    headers: { 'content-type': MIME[extname(target)] ?? 'application/octet-stream' },
  })
}

/** Scheme privileges, declared before `app` is ready. */
export const APP_SCHEME_PRIVILEGES = {
  scheme: APP_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: false, stream: true },
} as const
