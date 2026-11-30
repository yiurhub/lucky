/** One row a host plugin contributes to the desktop tray's right-click menu.
 *  The desktop fetches these rows on every open; a click round-trips to the
 *  host plugin that registered the id. */
export interface TrayMenuItem {
  /** Stable id, namespaced by the plugin (for example `my-plugin:action`). */
  readonly id: string
  readonly label: string
  /** Lower rows render first; built-ins occupy 0..99 and 1000. */
  readonly order?: number
  readonly type?: 'normal' | 'separator' | 'checkbox'
  readonly checked?: boolean
  readonly enabled?: boolean
}
