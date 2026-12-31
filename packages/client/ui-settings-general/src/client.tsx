/** Console page plugin: 通用. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { navigateTo } from '@lucky/ui-settings/panels.js'
import { t } from './general/locales.js'

const Panel = lazy(() => import('./general-panel.js').then(m => ({ default: m.GeneralPanel })))

export const name = '@lucky/ui-settings-general'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('general', {
    label: t('page.title'),
    icon: 'nav-general',
    render: () => <Panel navigate={navigateTo} />,
    prefetch: () => import('./general-panel.js'),
  }, { order: 10 }))
}
