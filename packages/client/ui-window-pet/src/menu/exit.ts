/** Pet menu: quit Lucky through the shared host entry. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { quitApp } from '@lucky/client-runtime/host.js'

export const name = 'pet-menu:exit'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.petActions.register('core:exit', {
    order: 100,
    label: '退出',
    icon: 'exit',
    run: () => { void quitApp() },
  }))
}
