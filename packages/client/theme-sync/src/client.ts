/** Theme backend sync: the shared lucky/dsh preference. Reads the durable
 *  value on boot, writes the user's pick, and adopts a change made in dsh's
 *  agents window from the event stream. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/client-runtime/plugins/host.js'
import { adoptRemoteMode, setThemeRemote, type ThemeMode } from '@lucky/ui-theme/theme.js'
import { invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'
import { connectEvents } from '@lucky/client-runtime/apis/events.js'

/** Plugin identity for boot diagnostics. */
export const name = '@lucky/theme-sync'

function modeOf(value: unknown): ThemeMode | null {
  return value === 'light' || value === 'dark' || value === 'system' ? value : null
}

export function apply(ctx: Context): void {
  ctx.effect(() => {
    let dispose: (() => void) | undefined
    let disposed = false
    // Defer the first host call one task so the locally persisted theme paints
    // first; the remote stack's lazy imports load after the window's first frame.
    const timer = setTimeout(() => {
      if (disposed) return
      setThemeRemote({
        async read() {
          const body = await invokeOrNull<{ mode?: unknown }>('theme.get')
          return modeOf(body?.mode)
        },
        write(mode) {
          void invokeEnvelope('theme.set', { mode })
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
      dispose = () => {
        setThemeRemote(null)
        off()
      }
    }, 0)
    return () => {
      disposed = true
      clearTimeout(timer)
      dispose?.()
    }
  }, 'theme: backend sync')
}
