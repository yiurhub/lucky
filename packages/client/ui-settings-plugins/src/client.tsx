/** Console page plugin: 插件. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './locales.js'

const Panel = lazy(() => import('./plugins-panel.js').then(m => ({ default: m.PluginsPanel })))

export const name = '@lucky/ui-settings-plugins'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('plugins', {
    label: t('page.label'),
    icon: 'nav-plugins',
    placement: 'bottom',
    render: () => <Panel />,
    prefetch: () => import('./plugins-panel.js'),
  }, { order: 70 }))
}
