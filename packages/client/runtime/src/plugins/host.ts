/** Lucky's browser-side plugin host, dsh's client shape: a frozen module table,
 *  a `__LuckyModuleLoader__` facade each bundle calls, one cordis Context per
 *  window, and effect-scoped registries for pages, pet surfaces and windows.
 *  This hosts LUCKY plugins (`~/.lucky/plugins/`, `lucky.client`) — a different
 *  kind from dsh plugin packages, which compose the dsh tree. */

import { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'
import type { ClientPluginManifest, ClientPluginManifestRow } from '@lucky/contracts/client-plugins.js'
import { getApiBaseUrl } from '../stores/client-settings.js'
import createLog from '../logging.js'
import { ExtensionRegistry } from './registry.js'

const log = createLog('client-plugins')

/** One console page — a nav row and the panel it renders. */
export interface ConsolePage {
  label: string
  /** Icon registry name (see the console's icon index). */
  icon: string
  render: () => ReactNode
}

/** One pet-window action-panel entry. */
export interface PetAction {
  label: string
  icon: string
  run: () => void
}

/** One rendered surface in the pet window. `overlay` paints above the stage. */
export interface PetSurface {
  slot?: 'root' | 'overlay'
  render: () => ReactNode
}

/** A window body a plugin contributes; the OS window itself is declared in the
 *  package manifest and opened through the shell's window registry. */
export interface PluginWindow {
  render: (query: URLSearchParams) => ReactNode
}

/** A client-side tool body the pet dispatcher runs for `client-tool:<name>`. */
export interface PetTool {
  run: (args: Record<string, unknown>) => unknown
}

export const pages = new ExtensionRegistry<ConsolePage>()
export const petActions = new ExtensionRegistry<PetAction>()
export const petSurfaces = new ExtensionRegistry<PetSurface>()
export const clientWindows = new ExtensionRegistry<PluginWindow>()
export const petTools = new ExtensionRegistry<PetTool>()

/** The services every plugin context carries. */
declare module '@deepseek-ai/cordis' {
  interface Context {
    pages: ExtensionRegistry<ConsolePage>
    petActions: ExtensionRegistry<PetAction>
    petSurfaces: ExtensionRegistry<PetSurface>
    windows: ExtensionRegistry<PluginWindow>
    petTools: ExtensionRegistry<PetTool>
    /** The window document this context belongs to ('' = pet, else ?window=). */
    windowName: string
  }
}

/** A plugin bundle's exports — dsh's client plugin contract. */
export interface ClientPluginModule {
  apply(ctx: Context): void | Promise<void>
  inject?: string[]
}

export interface ClientPluginEntry {
  id: string
  factory(require: (specifier: string) => unknown): ClientPluginModule
}

export type ModuleTable = Readonly<Record<string, unknown>>

export interface PluginBootResult {
  loaded: string[]
  failed: { id: string; error: string }[]
}

declare global {
  interface Window {
    __LuckyModuleLoader__?: { load(entry: ClientPluginEntry): void }
  }
}

const pending: ClientPluginEntry[] = []
let hostContext: Context | null = null

function installModuleLoader(): void {
  if (typeof window === 'undefined') return
  window.__LuckyModuleLoader__ ??= {
    load(entry: ClientPluginEntry): void {
      if (typeof entry.id === 'string' && typeof entry.factory === 'function') pending.push(entry)
    },
  }
}
installModuleLoader()

/** The context every window's registries live on, once booted. */
export function getPluginContext(): Context | null {
  return hostContext
}

/** Load one plugin bundle as a Blob module. A blob URL keeps bundles off the
 *  document's origin rules, so the same code rides the web head and the
 *  desktop's `lucky-app://` document without a new protocol route. */
async function importBundle(url: string): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const code = await res.text()
  const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
  try {
    await import(/* @vite-ignore */ blobUrl)
  } finally {
    URL.revokeObjectURL(blobUrl)
  }
}

async function fetchManifest(): Promise<ClientPluginManifestRow[]> {
  const base = await getApiBaseUrl()
  const res = await fetch(new URL('/api/v1/client-plugins', base), { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = (await res.json()) as ClientPluginManifest
  return Array.isArray(body.plugins) ? body.plugins : []
}

/** Fetch every installed bundle, then activate them on one cordis context.
 *  `modules` is the frozen table a bundle's `require` resolves against. */
export async function bootClientPlugins(
  modules: ModuleTable,
  windowName: string,
): Promise<PluginBootResult> {
  const result: PluginBootResult = { loaded: [], failed: [] }
  let rows: ClientPluginManifestRow[]
  try {
    rows = await fetchManifest()
  } catch (e) {
    log.warn(`manifest unavailable: ${e instanceof Error ? e.message : String(e)}`)
    return result
  }
  const base = await getApiBaseUrl()
  for (const row of rows) {
    try {
      await importBundle(new URL(row.url, base).href)
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      log.warn(`bundle ${row.id} failed: ${error}`)
      result.failed.push({ id: row.id, error })
    }
  }
  if (pending.length === 0) return result

  const ctx = new Context()
  ctx.provide('pages', pages)
  ctx.provide('petActions', petActions)
  ctx.provide('petSurfaces', petSurfaces)
  ctx.provide('windows', clientWindows)
  ctx.provide('petTools', petTools)
  ctx.provide('windowName', windowName)
  const require = (specifier: string): unknown => {
    if (!(specifier in modules)) throw new Error(`module "${specifier}" is not in the plugin module table`)
    return modules[specifier]
  }
  for (const entry of pending) {
    try {
      const mod = entry.factory(require)
      if (typeof mod.apply !== 'function') throw new Error('client plugin has no apply()')
      await ctx.plugin({ inject: mod.inject, apply: (pluginCtx: Context) => mod.apply(pluginCtx) })
      result.loaded.push(entry.id)
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      log.warn(`plugin ${entry.id} failed: ${error}`)
      result.failed.push({ id: entry.id, error })
    }
  }
  hostContext = ctx
  log.info(`client plugins loaded=${result.loaded.length} failed=${result.failed.length}`)
  return result
}
