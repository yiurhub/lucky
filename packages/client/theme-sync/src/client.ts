/** Theme backend sync: the shared lucky/dsh preference. Reads the durable
 *  value on boot, writes the user's pick, and adopts a change made in dsh's
 *  agents window from the event stream. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/client-runtime/plugins/host.js'
import { adoptRemoteMode, setThemeRemote, type ThemeMode } from '@lucky/ui-theme/theme.js'
import { restGet, restWrite } from '@lucky/client-runtime/apis/rest.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'

/** Plugin identity for boot diagnostics. */
export const name = '@lucky/theme-sync'

function modeOf(value: unknown): ThemeMode | null {
  return value === 'light' || value === 'dark' || value === 'system' ? value : null
}

export function apply(ctx: Context): void {
  ctx.effect(() => {
    setThemeRemote({
      async read() {
        const body = await restGet<{ mode?: unknown }>('/api/v1/theme')
        return modeOf(body?.mode)
      },
      write(mode) {
        void restWrite('PUT', '/api/v1/theme', { mode })
      },
    })
    const off = connectEvents(
      (event, payload) => {
        if (event !== 'theme.changed') return
        const mode = modeOf((payload as { mode?: unknown } | null)?.mode)
        if (mode !== null) adoptRemoteMode(mode)
      },
      () => undefined,
      undefined,
      { sessionFilter: false },
    )
    return () => {
      setThemeRemote(null)
      off()
    }
  }, 'theme: backend sync')
}
