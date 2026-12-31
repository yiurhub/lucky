/** Console page plugin: 角色. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './locales.js'

const Panel = lazy(() => import('./personas-panel.js').then(m => ({ default: m.PersonasPanel })))

export const name = '@lucky/ui-settings-personas'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('personas', {
    label: t('page.label'),
    icon: 'nav-personas',
    render: () => <Panel />,
    prefetch: () => import('./personas-panel.js'),
  }, { order: 20 }))
}
