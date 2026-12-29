/** Tray popup window plugin. Registers only in the tray document and mounts
 *  the menu directly — no shared window frame/providers, so the popup stays a
 *  small dedicated entry. */
import { createRoot } from 'react-dom/client'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { TrayMenu } from './tray.js'

export const name = '@lucky/ui-window-tray'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'tray') return
  ctx.effect(() => {
    const target = document.getElementById('app')
    if (!target) throw new Error('#app not found')
    target.dataset.mounted = '1'
    const root = createRoot(target)
    root.render(<TrayMenu />)
    return () => {
      delete target.dataset.mounted
      root.unmount()
    }
  })
}
