/** Console page plugin: 关于. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './locales.js'

const Panel = lazy(() => import('./about-panel.js').then(m => ({ default: m.AboutPanel })))

export const name = '@lucky/ui-settings-about'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('about', {
    label: t('page.label'),
    icon: 'nav-about',
    render: () => <Panel />,
    prefetch: () => import('./about-panel.js'),
  }, { order: 130 }))
}
