/** Console page plugin: 记忆. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './locales.js'

const Panel = lazy(() => import('./memory-panel.js').then(m => ({ default: m.MemoryPanel })))

export const name = '@lucky/ui-settings-memory'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('memory', {
    label: t('panel.title'),
    icon: 'nav-memory',
    render: () => <Panel />,
    prefetch: () => import('./memory-panel.js'),
  }, { order: 30 }))
}
