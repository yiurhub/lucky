/** The Lucky-plugin client graph the backend publishes and both shells
 *  consume: the browser bundles a window loads, and the OS windows a plugin
 *  declares. A Lucky plugin lives in the active dsh profile
 *  (`$DSH_HOME/profiles/web/` or `$DSH_HOME/profiles/desktop/`) and extends
 *  lucky's own windows. The row shape follows dsh's client-modules graph row
 *  (`id` + revisioned `url` + opaque `rev`) and the rebuilt frame follows dsh
 *  client-hmr's `{ id, rev }`. */

/** Graph id of the served `@lucky/web` document. A `rebuilt` frame for it
 *  reloads the page: built-in plugins are compiled into that build, so the
 *  document is the swap unit. */
export const SHELL_ARTIFACT_ID = '@lucky/web'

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

/** One installed plugin graph row: its browser bundle, revision and windows. */
export interface ClientPluginManifestRow {
  id: string
  /** Same-origin revisioned path serving the plugin's browser bundle. */
  url: string
  /** Artifact revision (dsh's mtime/ctime/size hash) selecting the build. */
  rev: string
  windows?: ClientPluginWindowSpec[]
}

export interface ClientPluginManifest {
  /** Consistency anchor over the rows. */
  rev: string
  plugins: ClientPluginManifestRow[]
}

/** Payload of the `plugins:rebuilt` bus event — dsh client-hmr's rebuilt frame. */
export interface ClientArtifactRebuilt {
  /** Plugin graph id, or {@link SHELL_ARTIFACT_ID} for the web document. */
  id: string
  /** Opaque revision of the rebuilt artifact. */
  rev: string
}
