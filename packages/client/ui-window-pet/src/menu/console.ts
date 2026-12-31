/** Pet menu: open the console window. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { openShellWindow } from '@lucky/client-runtime/host.js'
import { t } from './locales.js'

export const name = 'pet-menu:console'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.petActions.register('core:console', {
    order: 50,
    label: () => t('menu.console'),
    icon: 'console',
    run: () => { openShellWindow('console') },
  }))
}
