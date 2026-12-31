/** Agents window plugin. Registers the agents tray row in the tray document
 *  and mounts the agents window in its own document. */
import { lazy, Suspense } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { openShellWindow } from '@lucky/client-runtime/host.js'
import { Icon } from '@lucky/ui-primitives/icon.js'
import { t } from './locales.js'

const Component = lazy(async () => {
  const [mod] = await Promise.all([import('./agents.js'), import('@lucky/ui-window/style-console.css')])
  return { default: mod.AgentsShell }
})

export const name = '@lucky/ui-window-agents'

function AgentsIcon({ size }: { size?: number }): React.JSX.Element {
  return <Icon name="nav-agents" size={size ?? 16} />
}

export async function apply(ctx: Context): Promise<void> {
  if (ctx.windowName === 'tray') {
    ctx.effect(() => ctx.trayItems.register('core:agents', {
      group: 'windows',
      order: 30,
      icon: AgentsIcon,
      label: t('tray.agents'),
      run: () => { openShellWindow('agents') },
    }))
    // Left-clicking the tray icon opens the agents window (the menu itself
    // stays right-click only).
    ctx.effect(() => ctx.trayClick.register('core:agents', {
      run: () => { openShellWindow('agents') },
    }))
    return
  }
  if (ctx.windowName !== 'agents') return
  const [{ WindowProviders }, { mountWindow }] = await Promise.all([
    import('@lucky/ui-window/providers.js'),
    import('@lucky/ui-window/mount.js'),
  ])
  ctx.effect(() => mountWindow(() => (
    <WindowProviders><Suspense fallback={null}><Component /></Suspense></WindowProviders>
  )))
}
