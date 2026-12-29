/** Tray menu contracts shared by the desktop shell, the tray window and host
 *  plugins. The desktop shell owns the icon and the popup window; the menu
 *  rows come from window plugins (client registry) and host plugins (RPC). */

/** Padding between the popup window's outer bounds and the menu panels.
 *  Shared so the shell can anchor the panel edge while the renderer measures
 *  the full shadow box. */
export const TRAY_MENU_PADDING = 12

/** One level-2 row (submenu) a host plugin contributes. */
export interface TrayMenuChild {
  /** Stable id, namespaced by the plugin. Clicks round-trip by this id. */
  readonly id: string
  readonly label: string
  readonly order?: number
  readonly type?: 'normal' | 'checkbox'
  readonly checked?: boolean
  readonly enabled?: boolean
  readonly icon?: string
}

/** One row a host plugin contributes to the desktop tray's right-click menu.
 *  The tray window fetches these rows on every open; a click round-trips to
 *  the host plugin that registered the id. */
export interface TrayMenuItem {
  /** Stable id, namespaced by the plugin (for example `my-plugin:action`). */
  readonly id: string
  readonly label: string
  /** Lower rows render first; built-ins occupy 0..99 and 1000. */
  readonly order?: number
  readonly type?: 'normal' | 'separator' | 'checkbox'
  readonly checked?: boolean
  readonly enabled?: boolean
  /** Icon name from `@lucky/ui-primitives` (for example `sparkles`). */
  readonly icon?: string
  /** Rows sharing a group render together; groups appear in order of their
   *  lowest row. Omitted rows join the `plugins` group. */
  readonly group?: string
  /** Level-2 rows; open to the left of the level-1 menu. */
  readonly children?: readonly TrayMenuChild[]
}

/** Live window visibility the menu's `visible` predicates read. */
export interface TrayContextState {
  readonly petVisible: boolean
  readonly visible: Readonly<Record<string, boolean>>
}

/** What the tray window receives from the shell when it opens. */
export interface TrayWindowState extends TrayContextState {
  readonly open: boolean
}

/** Geometry used to anchor the tray popup to the tray icon. */
export interface TrayAnchor {
  readonly right: number
  readonly bottom: number
}

export interface TrayMenuSize {
  readonly width: number
  readonly height: number
}

export interface TrayWorkArea {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Place the popup so its menu panel's right/bottom edges sit at the anchor
 *  (the window carries `padding` of shadow space outside the panel), clamped
 *  into the display work area. The right/bottom anchor stays fixed while the
 *  renderer re-measures — a level-2 submenu grows leftwards without moving the
 *  level-1 panel and both panels keep the same height. */
export function placeTrayMenu(
  anchor: TrayAnchor,
  size: TrayMenuSize,
  workArea: TrayWorkArea,
  padding: number = TRAY_MENU_PADDING,
): { x: number; y: number; width: number; height: number } {
  const width = Math.max(1, Math.round(size.width))
  const height = Math.max(1, Math.round(size.height))
  let x = Math.round(anchor.right - width + padding)
  let y = Math.round(anchor.bottom - height + padding)
  x = Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - width))
  y = Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - height))
  return { x, y, width, height }
}
