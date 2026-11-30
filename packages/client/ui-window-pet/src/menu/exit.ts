/** Pet menu: close the pet window. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { shell } from '@lucky/client-runtime/host.js'

export const name = 'pet-menu:exit'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.petActions.register('core:exit', {
    order: 100,
    label: '退出',
    icon: 'exit',
    run: () => { void shell?.window.close() },
  }))
}
