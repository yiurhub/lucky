/**
 * Lucky-bridge plugin — the host face of a client-only plugin.
 *
 * The payload is the browser half (client.js, loaded by dsh's `dsh.client`
 * entry): it exposes dsh's own `uiWorkspace.openSession` as a page global,
 * which the desktop shell — the agents window's owner — calls over Electron's
 * executeJavaScript when a console click asks for a session. The host face
 * mounts nothing: navigation lives in the page, and the shell carries the
 * request there directly.
 */

import type { Context } from '@deepseek-ai/cordis'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-bridge'

/** No-op — the client bundle is the whole plugin. */
export function apply(_ctx: Context): void {}
