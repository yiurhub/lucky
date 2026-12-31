/** Console page plugin: 用量. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './usage/locales.js'

const Panel = lazy(() => import('./usage-panel.js').then(m => ({ default: m.UsagePanel })))

export const name = '@lucky/ui-settings-usage'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('usage', {
    label: t('page.label'),
    icon: 'nav-usage',
    render: () => <Panel />,
    prefetch: () => import('./usage-panel.js'),
  }, { order: 50 }))
}
