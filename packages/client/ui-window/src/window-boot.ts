import type { ClientPluginModule } from '@lucky/client-runtime/plugins/host.js'

/** One built-in plugin row the app build composed for a set of windows. */
export interface WindowPluginRow {
  readonly id: string
  readonly windows: readonly string[]
  readonly load: () => Promise<ClientPluginModule>
}

/** Resolved Cordis boot policy for one window document. */
export interface WindowBootPolicy {
  readonly windowName: string
  readonly selected: readonly { readonly id: string; readonly load: () => Promise<ClientPluginModule> }[]
  readonly hasBuiltinWindow: boolean
  readonly thirdParty: boolean
  readonly deferThirdParty: boolean
}

/**
 * Select the built-in plugins a window document boots and whether installed
 * bundles may join it. Shell-owned windows (declared by their plugin manifest)
 * skip installed bundles; windows with a built-in mount defer those bundles
 * behind the first frame, while plugin-declared windows wait for them.
 * @param rows - Built-in plugin rows composed by the web build.
 * @param windowName - Window document name (`''` is the pet window).
 * @param shellWindows - Window names whose document is shell-owned.
 * @param thirdParty - Explicit override for callers that opt out of installed bundles.
 * @returns The Cordis plugin boot policy for this window.
 */
export function windowBootPolicy(
  rows: readonly WindowPluginRow[],
  windowName: string,
  shellWindows: readonly string[] = [],
  thirdParty?: boolean,
): WindowBootPolicy {
  const selectedRows = rows.filter(row => row.windows.includes('*') || row.windows.includes(windowName))
  const hasBuiltinWindow = selectedRows.some(row => row.windows.includes(windowName))
  const allowThirdParty = thirdParty ?? !shellWindows.includes(windowName)
  return {
    windowName,
    selected: selectedRows.map(row => ({ id: row.id, load: row.load })),
    hasBuiltinWindow,
    thirdParty: allowThirdParty,
    deferThirdParty: allowThirdParty && hasBuiltinWindow,
  }
}
