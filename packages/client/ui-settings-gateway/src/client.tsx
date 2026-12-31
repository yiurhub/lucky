/** Console page plugin: 网关. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './locales.js'

const Panel = lazy(() => import('./gateway-panel.js').then(m => ({ default: m.GatewayPanel })))

export const name = '@lucky/ui-settings-gateway'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('gateway', {
    label: t('panel.title'),
    icon: 'nav-gateway',
    render: () => <Panel />,
    prefetch: () => import('./gateway-panel.js'),
  }, { order: 100 }))
}
