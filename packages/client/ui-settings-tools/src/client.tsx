/** Console page plugin: 工具. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './tools/locales.js'

const Panel = lazy(() => import('./tools-panel.js').then(m => ({ default: m.ToolsPanel })))

export const name = '@lucky/ui-settings-tools'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('tools', {
    label: t('page.label'),
    icon: 'nav-tools',
    render: () => <Panel />,
    prefetch: () => import('./tools-panel.js'),
  }, { order: 60 }))
}
