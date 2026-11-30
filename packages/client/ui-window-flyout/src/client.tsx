/** Flyout window plugin. Registers only in the matching document. */

import { lazy, Suspense } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { mountWindow } from '@lucky/ui-window/mount.js'

const Component = lazy(async () => {
  const [mod] = await Promise.all([import('./flyout.js'), import('@lucky/ui-window/style-console.css')])
  return { default: mod.FlyoutRoot }
})

export const name = '@lucky/ui-window-flyout'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'flyout') return
  const query = new URLSearchParams(window.location.search)
  ctx.effect(() => mountWindow(() => (
    <Suspense fallback={null}><Component kind={query.get('kind') ?? ''} /></Suspense>
  )))

}
