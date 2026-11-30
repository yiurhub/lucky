/** Windows system tray: the always-present way back to the pet and the
 *  console, plus the host-plugin rows and the explicit quit entry. The pet
 *  has no taskbar button and the console/agents windows hide on close, so
 *  without this an accidentally hidden window has no way back. */
import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import type { TrayMenuItem } from '@lucky/contracts/tray.js'
import { scope } from './log.js'

const log = scope('tray')

export interface TrayActions {
  showPet(): void
  openConsole(): void
  openAgents(): void
  quit(): void
  /** Host-plugin rows, read on every open. */
  pluginMenu?(): Promise<readonly TrayMenuItem[]>
  /** Send one plugin row's click back to its owning host plugin. */
  clickPluginItem?(id: string): void
}

let tray: Tray | null = null

function pluginTemplate(items: readonly TrayMenuItem[], actions: TrayActions): MenuItemConstructorOptions[] {
  const rows = items.map((item): MenuItemConstructorOptions => {
    if (item.type === 'separator') return { type: 'separator' }
    return {
      label: item.label,
      ...(item.type === 'checkbox' ? { type: 'checkbox', checked: item.checked === true } : {}),
      enabled: item.enabled !== false,
      click: () => { actions.clickPluginItem?.(item.id) },
    }
  })
  while (rows[0]?.type === 'separator') rows.shift()
  while (rows.at(-1)?.type === 'separator') rows.pop()
  return rows
}

function template(items: readonly TrayMenuItem[], actions: TrayActions): MenuItemConstructorOptions[] {
  const pluginRows = pluginTemplate(items, actions)
  return [
    { label: '显示宠物', click: () => { actions.showPet() } },
    { label: '控制台', click: () => { actions.openConsole() } },
    { label: '智能体', click: () => { actions.openAgents() } },
    ...(pluginRows.length === 0 ? [] : [{ type: 'separator' as const }, ...pluginRows]),
    { type: 'separator' },
    { label: '退出', click: () => { actions.quit() } },
  ]
}

async function openMenu(actions: TrayActions): Promise<void> {
  let rows: readonly TrayMenuItem[] = []
  try {
    rows = await actions.pluginMenu?.() ?? []
  } catch (error) {
    log.warn(`tray plugin menu unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }
  tray?.popUpContextMenu(Menu.buildFromTemplate(template(rows, actions)))
}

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
  tray.on('right-click', () => { void openMenu(actions) })
  tray.on('click', () => { actions.showPet() })
}

/** Remove the icon once the quit handoff has taken over. */
export function disposeTray(): void {
  tray?.destroy()
  tray = null
}
