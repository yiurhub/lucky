/** Hot reload of the served client artifacts — lucky's browser half of dsh's
 *  client-hmr design: follow the backend's graph-change and `rebuilt` frames,
 *  reconcile the installed plugin entries against the current graph, and swap
 *  only changed entries. A rebuilt plugin bundle reloads that one entry; a
 *  rebuilt `@lucky/web` document reloads the page (built-in plugins are
 *  compiled into that build). */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/client-runtime/plugins/host.js'
import { reloadInstalledPlugin, syncInstalledPlugins } from '@lucky/client-runtime/plugins/host.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'
import { SHELL_ARTIFACT_ID } from '@lucky/contracts/client-plugins.js'

/** Plugin identity for boot diagnostics. */
export const name = '@lucky/client-plugins-hmr'

export function apply(ctx: Context): void {
  ctx.effect(
    () => connectEvents(
      (event, payload) => {
        // The stream's opening frame (and every reconnect's) is the baseline
        // sync; `plugins.changed` is the host's graph-change frame.
        if (event === 'gateway.ready' || event === 'plugins.changed') {
          void syncInstalledPlugins()
          return
        }
        if (event !== 'plugins.rebuilt') return
        const { id, rev } = (payload ?? {}) as { id?: unknown; rev?: unknown }
        if (typeof id !== 'string' || typeof rev !== 'string') return
        if (id === SHELL_ARTIFACT_ID) {
          window.location.reload()
          return
        }
        void reloadInstalledPlugin(id, rev)
      },
      () => undefined,
      undefined,
      { sessionFilter: false },
    ),
    'plugins: hot reload',
  )
}
