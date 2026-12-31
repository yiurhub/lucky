/** Console page plugin: 模型. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './providers/locales.js'

const Panel = lazy(() => import('./providers-panel.js').then(m => ({ default: m.ProvidersPanel })))

export const name = '@lucky/ui-settings-providers'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('providers', {
    label: t('page.title'),
    icon: 'nav-models',
    render: () => <Panel />,
    prefetch: () => import('./providers-panel.js'),
  }, { order: 80 }))
}
