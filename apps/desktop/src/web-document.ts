/** The application document: the built `@lucky/web` tree served to every window
 *  over the `lucky-app` scheme, plus the URL each window loads.
 *
 *  The scheme is what dsh's desktop uses in place of `file://`: a standard,
 *  secure origin the app owns, so its storage and CSP are the app's rather than
 *  a `file://` document's. The API is reached at an absolute URL (`baseUrl`)
 *  from either origin, so nothing here forwards requests. */
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, net, protocol } from 'electron'
import { faviconPath } from '@lucky/assets'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('web-document')

/** The scheme every window's document comes from. */
const APP_SCHEME = 'lucky-app'
const APP_HOST = 'app'

/** Remote web origin, set once the shell settings load. When present every
 *  window is a document on that origin and the local build is unused. */
let remoteBaseUrl: string | null = null
export function setRemoteBaseUrl(value: string | undefined): void {
  remoteBaseUrl = value?.replace(/\/+$/u, '') ?? null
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
  if (remoteBaseUrl !== null) return `${remoteBaseUrl}/${suffix}`
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) return `${devUrl}/${suffix}`
  return `${APP_SCHEME}://${APP_HOST}/${suffix}`
}

/** Register the app scheme and its handler. Must run after `app` is ready. */
export function registerAppProtocol(): void {
  protocol.handle(APP_SCHEME, request => serveAppDocument(request))
  log.info(`${APP_SCHEME}://${APP_HOST}/ → ${webDistRoot()}`)
}

/** Serve one request from the built web tree. No injection: the client reads
 *  the backend's address from the host it is already talking to — the preload's
 *  settings bridge here, its own origin in a browser. */
async function serveAppDocument(request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (url.hostname !== APP_HOST) return new Response(null, { status: 404 })
  const root = resolve(webDistRoot())
  const pathname = url.pathname === '/' || url.pathname.endsWith('/')
    ? `${url.pathname}index.html`
    : url.pathname
  // The app icon has one owner (@lucky/assets); the web tree carries no copy.
  if (pathname === '/favicon.ico') {
    return net
      .fetch(pathToFileURL(faviconPath).toString(), { method: request.method })
      .catch(() => new Response(null, { status: 404 }))
  }
  const target = resolve(root, '.' + pathname)
  // `resolve` normalizes `..` away, so containment is a prefix test on the
  // resolved root — a traversal never reaches this read.
  if (!target.startsWith(root + sep)) return new Response(null, { status: 403 })
  // `net.fetch` on a file URL answers with the content type its extension
  // implies, so the shell carries no MIME table of its own.
  return net
    .fetch(pathToFileURL(target).toString(), { method: request.method })
    .catch(() => new Response(null, { status: 404 }))
}

/** Whether a URL is one of this app's own documents: the app scheme in a
 *  packaged run, the web app's dev server in development. Anything else — the
 *  dsh host's page the agents view shows — is a foreign document that brings
 *  its own policy, so this app's CSP must not be laid over it. */
export function ownsDocument(url: string): boolean {
  if (remoteBaseUrl !== null && url.startsWith(`${remoteBaseUrl}/`)) return true
  const devBase = (process.env.ELECTRON_RENDERER_URL ?? '').replace(/\/+$/u, '')
  return url.startsWith(`${APP_SCHEME}://`) || (devBase !== '' && url.startsWith(`${devBase}/`))
}

/** Scheme privileges, declared before `app` is ready. */
export const APP_SCHEME_PRIVILEGES = {
  scheme: APP_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: false, stream: true },
} as const
