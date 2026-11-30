/** Console page plugin: 配置. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'

const Panel = lazy(() => import('./backend-panel.js').then(m => ({ default: m.BackendPanel })))

export const name = '@lucky/ui-settings-backend'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('backend', {
    label: '配置',
    icon: 'nav-backend',
    render: () => <Panel />,
    prefetch: () => import('./backend-panel.js'),
  }, { order: 125 }))
}
