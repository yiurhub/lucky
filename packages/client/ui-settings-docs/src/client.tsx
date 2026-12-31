/** Console page plugin: 插件开发文档. Registers above 插件 in the bottom nav. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './locales.js'

const Panel = lazy(() => import('./docs-panel.js').then(m => ({ default: m.DocsPanel })))

export const name = '@lucky/ui-settings-docs'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('plugin-docs', {
    label: t('page.label'),
    icon: 'nav-docs',
    placement: 'bottom',
    render: () => <Panel />,
    prefetch: () => import('./docs-panel.js'),
  }, { order: 60 }))
}
