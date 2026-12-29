/** Approval window plugin. Registers only in the matching document. */

import { lazy, Suspense } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'

const Component = lazy(async () => {
  const [mod] = await Promise.all([import('./approval.js'), import('@lucky/ui-window/style-console.css')])
  return { default: mod.ApprovalWindow }
})

export const name = '@lucky/ui-window-approval'

export async function apply(ctx: Context): Promise<void> {
  if (ctx.windowName !== 'approval') return
  const { mountWindow } = await import('@lucky/ui-window/mount.js')
  ctx.effect(() => mountWindow(() => <Suspense fallback={null}><Component /></Suspense>))
}
