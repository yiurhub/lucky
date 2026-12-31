/** Console page plugin: 会话. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './locales.js'

const Panel = lazy(() => import('./sessions-panel.js').then(m => ({ default: m.SessionsPanel })))

export const name = '@lucky/ui-settings-sessions'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('sessions', {
    label: t('panel.title'),
    icon: 'nav-sessions',
    render: () => <Panel />,
    prefetch: () => import('./sessions-panel.js'),
  }, { order: 40 }))
}
