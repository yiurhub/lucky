/** The Lucky-plugin manifest the backend publishes and both shells consume:
 *  the browser bundles a window loads, and the OS windows a plugin declares.
 *  A Lucky plugin (`~/.lucky/profiles/default/`) extends lucky's own windows; it is not
 *  a dsh plugin package, which composes the dsh tree instead. */

/** One OS window a plugin package declares (package.json `lucky.windows`). */
export interface ClientPluginWindowSpec {
  id: string
  title: string
  width: number
  height: number
  minWidth?: number
  minHeight?: number
  alwaysOnTop?: boolean
  /** Hide on close and keep the renderer alive for an instant reopen. */
  hideOnClose?: boolean
}

/** One installed plugin: its browser bundle path, plus any OS windows. */
export interface ClientPluginManifestRow {
  id: string
  /** Same-origin path serving the plugin's browser bundle. */
  url: string
  windows?: ClientPluginWindowSpec[]
}

export interface ClientPluginManifest {
  plugins: ClientPluginManifestRow[]
}
