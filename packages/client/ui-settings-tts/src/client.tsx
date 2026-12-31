/** Console page plugin: 语音. Registers only in the console document. */

import { lazy } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { t } from './tts/locales.js'

const Panel = lazy(() => import('./tts-panel.js').then(m => ({ default: m.TtsPanel })))

export const name = '@lucky/ui-settings-tts'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => ctx.pages.register('tts', {
    label: t('page.label'),
    icon: 'nav-tts',
    render: () => <Panel />,
    prefetch: () => import('./tts-panel.js'),
  }, { order: 90 }))
}
