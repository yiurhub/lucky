/** Console page plugin: 权限. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './locales.js'

const Panel = lazy(() => import('./permissions-panel.js').then(m => ({ default: m.PermissionsPanel })))

export const name = '@lucky/ui-settings-permissions'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('permissions', {
    label: t('nav.title'),
    icon: 'nav-permissions',
    render: () => <Panel />,
    prefetch: () => import('./permissions-panel.js'),
  }, { order: 120 }))
}
