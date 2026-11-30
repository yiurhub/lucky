/** Bubbles window plugin. Registers only in the matching document. */

import { lazy, Suspense } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { mountWindow } from '@lucky/ui-window/mount.js'

const Component = lazy(() => import('@lucky/ui-components/bubble-overlay.js').then(m => ({ default: m.BubbleOverlay })))

export const name = '@lucky/ui-window-bubbles'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'bubbles') return
  ctx.effect(() => mountWindow(() => <Suspense fallback={null}><Component /></Suspense>))

}
