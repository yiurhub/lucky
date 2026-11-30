/** Installed-plugin hot reload: the backend announces `plugins:changed` after
 *  every install, remove, or update; the kernel retracts the running plugin
 *  fibers and applies the new manifest on the same context. Built-in windows
 *  stay mounted. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/client-runtime/plugins/host.js'
import { reloadInstalledPlugins } from '@lucky/client-runtime/plugins/host.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'

/** Plugin identity for boot diagnostics. */
export const name = '@lucky/client-plugins-hmr'

export function apply(ctx: Context): void {
  ctx.effect(
    () => connectEvents(
      (event) => {
        if (event === 'plugins.changed') void reloadInstalledPlugins()
      },
      () => undefined,
      undefined,
      { sessionFilter: false },
    ),
    'plugins: hot reload',
  )
}
