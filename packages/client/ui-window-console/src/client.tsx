/** Console window plugin. Registers the console tray row in the tray document
 *  and mounts the console window in its own document. */
import { lazy, Suspense } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { openShellWindow } from '@lucky/client-runtime/host.js'
import { Icon } from '@lucky/ui-primitives/icon.js'
import { t } from './locales.js'

const Component = lazy(async () => {
  const [mod] = await Promise.all([import('./console.js'), import('@lucky/ui-window/style-console.css'), import('@lucky/ui-window/style-console-panels.css')])
  return { default: mod.Settings }
})

export const name = '@lucky/ui-window-console'

function ConsoleIcon({ size }: { size?: number }): React.JSX.Element {
  return <Icon name="console" size={size ?? 16} />
}

export async function apply(ctx: Context): Promise<void> {
  if (ctx.windowName === 'tray') {
    ctx.effect(() => ctx.trayItems.register('core:console', {
      group: 'windows',
      order: 20,
      icon: ConsoleIcon,
      label: t('tray.console'),
      run: () => { openShellWindow('console') },
    }))
    return
  }
  if (ctx.windowName !== 'console') return
  const { mountWindow } = await import('@lucky/ui-window/mount.js')
  ctx.effect(() => mountWindow(() => (
    <Suspense fallback={null}><Component /></Suspense>
  ), true))
}
