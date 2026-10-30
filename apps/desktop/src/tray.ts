/** Windows system tray: the always-present way back to the pet and the
 *  console, plus the explicit quit entry. The pet has no taskbar button and
 *  the console/agents windows hide on close, so without this an accidentally
 *  hidden window has no way back. */
import { Menu, nativeImage, Tray } from 'electron'
import { scope } from './log.js'

const log = scope('tray')

export interface TrayActions {
  showPet(): void
  openConsole(): void
  openAgents(): void
  quit(): void
}

let tray: Tray | null = null

/** Create the tray icon once; a second call is a no-op. */
export function setupTray(iconPath: string, actions: TrayActions): void {
  if (tray !== null) return
  try {
    const icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) {
      log.warn(`tray icon missing: ${iconPath}`)
      return
    }
    tray = new Tray(icon)
  } catch (e) {
    log.warn(`tray unavailable: ${e instanceof Error ? e.message : String(e)}`)
    return
  }
  tray.setToolTip('Lucky Live2D')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示宠物', click: () => { actions.showPet() } },
    { label: '控制台', click: () => { actions.openConsole() } },
    { label: '智能体', click: () => { actions.openAgents() } },
    { type: 'separator' },
    { label: '退出', click: () => { actions.quit() } },
  ]))
  tray.on('click', () => { actions.showPet() })
}

/** Remove the icon once the quit handoff has taken over. */
export function disposeTray(): void {
  tray?.destroy()
  tray = null
}
