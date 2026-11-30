/** Pet menu: persona picker. One Cordis fiber, one menu function. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { shell } from '@lucky/client-runtime/host.js'

export const name = 'pet-menu:persona'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.petActions.register('core:persona', {
    order: 10,
    label: context => context.personaName ?? '角色',
    icon: 'persona',
    run: () => { void shell?.flyout.open({ kind: 'personas' }) },
  }))
}
