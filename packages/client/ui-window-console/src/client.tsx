/** Console window plugin. Registers only in the matching document. */

import { lazy, Suspense } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { mountWindow } from '@lucky/ui-window/mount.js'

const Component = lazy(async () => {
  const [mod] = await Promise.all([import('./console.js'), import('@lucky/ui-window/style-console.css'), import('@lucky/ui-window/style-console-panels.css')])
  return { default: mod.Settings }
})

export const name = '@lucky/ui-window-console'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'console') return
  ctx.effect(() => mountWindow(() => (
    <Suspense fallback={null}><Component /></Suspense>
  ), true))

}
