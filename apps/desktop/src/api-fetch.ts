import { session } from 'electron'

/** Main-process API fetch over Chromium's session stack: the browser-auth
 *  cookie minted when a remote address was signed in rides every request the
 *  same way it rides a window's own fetch. */
export function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  return session.defaultSession.fetch(input, { credentials: 'include', ...init })
}
