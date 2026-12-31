/** Pet window plugin. Registers the pet document's tray rows (show the Live2D
 *  window while hidden + quit) in the tray document; the pet window itself
 *  mounts from ./pet-window.js only when this is the pet document. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { quitApp, shell } from '@lucky/client-runtime/host.js'
import { Icon } from '@lucky/ui-primitives/icon.js'
import { t } from './menu/locales.js'

export const name = '@lucky/ui-window-pet'

function PetIcon({ size }: { size?: number }): React.JSX.Element {
  return <Icon name="persona" size={size ?? 16} />
}

function ExitIcon({ size }: { size?: number }): React.JSX.Element {
  return <Icon name="exit" size={size ?? 16} />
}

export async function apply(ctx: Context): Promise<void> {
  if (ctx.windowName === 'tray') {
    ctx.effect(() => ctx.trayItems.register('core:pet', {
      group: 'windows',
      order: 10,
      icon: PetIcon,
      // The window only exists for a persona that binds (or id-matches) an
      // installed model; no model means no show/hide row to offer.
      visible: context => context.petAvailable,
      // Action follows the Live2D window state: hide while shown, show while hidden.
      label: context => context.petVisible ? t('tray.hidePet') : t('tray.showPet'),
      run: (context) => { void shell?.window.setPetVisible(!context.petVisible) },
    }))
    ctx.effect(() => ctx.trayItems.register('core:exit', {
      group: 'system',
      order: 1000,
      icon: ExitIcon,
      label: () => t('tray.exit'),
      run: () => { void quitApp() },
    }))
    return
  }
  if (ctx.windowName !== '') return
  const { mountPetWindow } = await import('./pet-window.js')
  mountPetWindow(ctx)
}
