/** The application document: the URL every window loads.
 *
 *  The windows load the web application at its own address — the one a browser
 *  opens — so the desktop and the web are one origin with one set of stored
 *  preferences rather than two. The backend serves that address, and the shell
 *  starts it; the shell itself opens no port and serves no copy. */
import log from './log.js'

/** The application's origin, set once at boot. */
let origin = ''

/**
 * Point the windows at the application's own URL.
 * @param baseUrl - the backend's address, which is where the app is served.
 */
export function setAppDocument(baseUrl: string): void {
  origin = baseUrl.replace(/\/+$/u, '')
  log.info(`[app-document] ${origin}`)
}

/** The document URL for one window. `entry` names a dedicated document
 *  (ask.html / approval.html); without one the shared index.html answers,
 *  picked apart by its query. */
export function appUrl(query: Record<string, string>, entry?: string): string {
  const search = new URLSearchParams(query).toString()
  return `${origin}/${entry ?? ''}${search === '' ? '' : `?${search}`}`
}

/** Whether a URL is one of this app's own documents. Anything else — the dsh
 *  host's page the agents view shows — is a foreign document that brings its
 *  own policy, so this app's CSP must not be laid over it. */
export function ownsDocument(url: string): boolean {
  return origin !== '' && url.startsWith(origin)
}
