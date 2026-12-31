/** Pet menu: always-on-top toggle. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { updateSettings } from '@lucky/client-runtime/stores/index.js'
import { t } from './locales.js'

export const name = 'pet-menu:pin'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.petActions.register('core:pin', {
    order: 40,
    label: () => t('menu.pin'),
    icon: context => context.alwaysOnTop ? 'pin' : 'pin-off',
    keepOpen: true,
    run: (context) => { void updateSettings({ alwaysOnTop: !context.alwaysOnTop }) },
  }))
}
