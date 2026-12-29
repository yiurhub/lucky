/** Pet window plugin. Registers the pet document's tray rows (show the Live2D
 *  window while hidden + quit) in the tray document; the pet window itself
 *  mounts from ./pet-window.js only when this is the pet document. */
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { shell } from '@lucky/client-runtime/host.js'
import { Icon } from '@lucky/ui-primitives'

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
      // Action follows the Live2D window state: hide while shown, show while hidden.
      label: context => context.petVisible ? '隐藏 Live2D 窗口' : '显示 Live2D 窗口',
      run: (context) => { void shell?.window.setPetVisible(!context.petVisible) },
    }))
    ctx.effect(() => ctx.trayItems.register('core:exit', {
      group: 'system',
      order: 1000,
      icon: ExitIcon,
      label: '退出',
      run: () => { void shell?.app.quit() },
    }))
    return
  }
  if (ctx.windowName !== '') return
  const { mountPetWindow } = await import('./pet-window.js')
  mountPetWindow(ctx)
}
