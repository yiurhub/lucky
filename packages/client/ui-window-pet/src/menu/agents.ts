/** Pet menu: open the agents window. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { openShellWindow } from '@lucky/client-runtime/host.js'
import { t } from './locales.js'

export const name = 'pet-menu:agents'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.petActions.register('core:agents', {
    order: 60,
    label: () => t('menu.agents'),
    icon: 'nav-agents',
    run: () => { openShellWindow('agents') },
  }))
}
