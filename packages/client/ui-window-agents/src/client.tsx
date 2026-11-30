/** Agents window plugin. Registers only in the matching document. */

import { lazy, Suspense } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { mountWindow } from '@lucky/ui-window/mount.js'
import { WindowProviders } from '@lucky/ui-window/providers.js'

const Component = lazy(async () => {
  const [mod] = await Promise.all([import('./agents.js'), import('@lucky/ui-window/style-console.css')])
  return { default: mod.AgentsShell }
})

export const name = '@lucky/ui-window-agents'

export function apply(ctx: Context): void {
  if (ctx.windowName !== 'agents') return
  ctx.effect(() => mountWindow(() => (
    <WindowProviders><Suspense fallback={null}><Component /></Suspense></WindowProviders>
  )))

}
