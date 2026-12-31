/** Lucky's browser-side plugin host, dsh's client shape: a frozen module table,
 *  a `__ModuleLoader__` facade each bundle calls, one cordis Context per
 *  window, and effect-scoped registries for pages, pet surfaces and windows.
 *  This hosts LUCKY plugins (packages in the active dsh profile,
 *  `$DSH_HOME/profiles/<web|desktop>`, carrying a `lucky.client` face) — a
 *  different kind from dsh plugin packages, which compose the dsh tree. */

import { Context, type Fiber } from '@deepseek-ai/cordis'
import type { ComponentType, ReactNode } from 'react'
import type { ClientPluginManifest, ClientPluginManifestRow } from '@lucky/contracts/client-plugins.js'
import { getBackendUrl } from '@lucky/client-runtime/stores/client-settings.js'
import { setRemoteContext } from '@lucky/client-runtime/remote/context.js'
import createLog from '@lucky/client-runtime/logging.js'
import { ExtensionRegistry } from './registry.js'
import { slots } from './slots.js'

const log = createLog('client-plugins')

/** One console page — a nav row and the panel it renders. */
export interface ConsolePage {
  /** Load this page's chunk ahead of a click (nav hover). */
  prefetch?: () => Promise<unknown>
  label: string
  /** Icon registry name (see the console's icon index). */
  icon: string
  /** Pin the row at the bottom of the shell's navigation. */
  placement?: 'bottom'
  render: () => ReactNode
}

/** One built-in plugin as the build composed it. */
export interface BuiltinPluginInfo {
  id: string
  version?: string
  description?: string
}

/** Values a pet-menu action can read at render time without subscribing to a store. */
export interface PetActionContext {
  readonly alwaysOnTop: boolean
  readonly personaId: string | null
  readonly personaName: string | null
  readonly ttsEnabled: boolean
}

/** One pet-window action-panel entry. Every built-in menu function is a
 *  separate `ctx.petActions` contribution; third-party plugins use the same
 *  registration entry. */
export interface PetAction {
  label: string | ((context: PetActionContext) => string)
  icon: string | ((context: PetActionContext) => string)
  /** Lower values render first; the action panel uses this as its menu order. */
  order?: number
  visible?: (context: PetActionContext) => boolean
  /** Keep the panel open after the action runs (toggles). */
  keepOpen?: boolean
  run: (context: PetActionContext) => void | Promise<void>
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
  /** `standard` (default) wraps the body in the shared chrome and providers;
   *  `none` lets a built-in render its whole document. */
  chrome?: 'standard' | 'none'
}

/** A client-side tool body the pet dispatcher runs for `client-tool:<name>`. */
export interface PetTool {
  run: (args: Record<string, unknown>) => unknown
}

/** A tray row's icon: a React component (rendered with `{ size }`) or any
 *  renderable node (for example `<Icon name="console" />`). Plugins bring
 *  their own icon rather than naming a global icon table. */
export type TrayIcon = ComponentType<{ size?: number }> | ReactNode

/** Values a tray menu row can read when it renders and runs. */
export interface TrayMenuContext {
  /** True while the Live2D pet window is visible. */
  readonly petVisible: boolean
  /** Whether the followed session's persona resolves to an installed Live2D
   *  model; the pet show/hide row is offered only while true. */
  readonly petAvailable: boolean
  /** Visibility of any named OS window (`pet`, `console`, `agents`, …). */
  isVisible: (name: string) => boolean
}

/** Props a level-2 panel component receives. */
export interface TrayPanelProps {
  /** Close the whole tray menu (call after an action). */
  close: () => void
  /** Live menu context (window visibility). */
  context: TrayMenuContext
}

/** One tray right-click menu row a window plugin contributes. */
export interface TrayItem {
  label: string | ((context: TrayMenuContext) => string)
  icon?: TrayIcon
  /** Rows sharing a group render together between dividers; omitted rows
   *  join the `plugins` group. */
  group?: string
  order?: number
  type?: 'normal' | 'separator' | 'checkbox'
  checked?: boolean | ((context: TrayMenuContext) => boolean)
  enabled?: boolean | ((context: TrayMenuContext) => boolean)
  visible?: (context: TrayMenuContext) => boolean
  danger?: boolean
  /** Level-2 panel component; rendered to the left of the level-1 menu at the
   * same height when the row is hovered or activated. */
  panel?: ComponentType<TrayPanelProps>
  run?: (context: TrayMenuContext) => void | Promise<void>
  /** Keep the menu open after the action runs (toggles). */
  keepOpen?: boolean
}

/** Action run when the tray icon itself is clicked (left click). The tray menu
 *  stays right-click only; plugins that want a click destination register it
 *  here (the agents window plugin opens agents). First entry by order wins. */
export interface TrayClickAction {
  run: (context: TrayMenuContext) => void | Promise<void>
}

/** Menu-level sizing a plugin can change; omitted = content-adaptive. */
export interface TrayMenuConfig {
  /** Fixed panel width in CSS px. Omit for adaptive width. */
  width?: number
  /** Multiplier on type/padding/icon size (default 1). */
  scale?: number
}

export const pages = new ExtensionRegistry<ConsolePage>()
export const petActions = new ExtensionRegistry<PetAction>()
export const petSurfaces = new ExtensionRegistry<PetSurface>()
export const clientWindows = new ExtensionRegistry<PluginWindow>()
export const petTools = new ExtensionRegistry<PetTool>()
export const trayItems = new ExtensionRegistry<TrayItem>()
export const trayMenuConfig = new ExtensionRegistry<TrayMenuConfig>()
export const trayClick = new ExtensionRegistry<TrayClickAction>()

/** The services every plugin context carries. */
declare module '@deepseek-ai/cordis' {
  interface Context {
    pages: ExtensionRegistry<ConsolePage>
    petActions: ExtensionRegistry<PetAction>
    petSurfaces: ExtensionRegistry<PetSurface>
    windows: ExtensionRegistry<PluginWindow>
    petTools: ExtensionRegistry<PetTool>
    /** Desktop tray right-click rows contributed by window plugins. */
    trayItems: ExtensionRegistry<TrayItem>
    /** Tray menu sizing/scale contributed by window plugins. */
    trayMenuConfig: ExtensionRegistry<TrayMenuConfig>
    /** Tray icon click (left click) action contributed by client plugins. */
    trayClick: ExtensionRegistry<TrayClickAction>
    /** Named UI regions the window plugins render. */
    slots: typeof slots
    /** The window document this context belongs to ('' = pet, else ?window=). */
    windowName: string
  }
}

/** A plugin module's exports — dsh's client plugin contract. */
export interface ClientPluginModule {
  /** Plugin identity for boot diagnostics; absent on anonymous modules. */
  name?: string
  apply(ctx: Context): void | Promise<void>
  inject?: string[]
}

export interface ClientPluginEntry {
  id: string
  factory(require: (specifier: string) => unknown): ClientPluginModule
}

export interface BootOptions {
  /** Cordis plugin modules compiled into the app, loaded before installed
   *  bundles on the same context. The list is the composition; each module
   *  decides what it contributes from `ctx.windowName`. */
  plugins?: ReadonlyArray<Promise<ClientPluginModule>>
  /** Load installed profile bundles too; shell-owned windows skip them. */
  thirdParty?: boolean
}

export type ModuleTable = Readonly<Record<string, unknown>>

export interface PluginBootResult {
  loaded: string[]
  failed: { id: string; error: string }[]
}

declare global {
  interface Window {
    __ModuleLoader__?: { load(entry: ClientPluginEntry): void }
  }
}

const pending: ClientPluginEntry[] = []
let hostContext: Context | null = null
let builtinInfo: readonly BuiltinPluginInfo[] = []

/** Publish the build-generated built-in plugin metadata to the settings UI. */
export function setBuiltinPluginInfo(info: readonly BuiltinPluginInfo[]): void {
  builtinInfo = info
}

/** The built-in plugin metadata composed into this app build. */
export function getBuiltinPluginInfo(): readonly BuiltinPluginInfo[] {
  return builtinInfo
}

function installModuleLoader(): void {
  if (typeof window === 'undefined') return
  window.__ModuleLoader__ ??= {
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
async function importBundle(url: string, cacheBust = false): Promise<void> {
  const target = cacheBust ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : url
  const res = await fetch(target, { signal: AbortSignal.timeout(15_000) })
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
  const base = await getBackendUrl()
  const res = await fetch(new URL('/client-plugins/manifest.json', base), { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = (await res.json()) as ClientPluginManifest
  return Array.isArray(body.plugins) ? body.plugins : []
}

/** Module table of the live boot; hot reload reuses it. */
let bootModules: ModuleTable | null = null
let bootThirdParty = false
let installedFibers: Array<{ id: string; fiber: Fiber }> = []

async function activate(
  ctx: Context,
  entries: Array<{ id: string; module: ClientPluginModule }>,
  result: PluginBootResult,
  owned: boolean,
): Promise<void> {
  for (const { id, module } of entries) {
    try {
      if (typeof module.apply !== 'function') throw new Error('client plugin has no apply()')
      const fiber = await ctx.plugin({
        inject: module.inject,
        apply: (pluginCtx: Context) => module.apply(pluginCtx),
      })
      if (owned) installedFibers.push({ id, fiber })
      result.loaded.push(id)
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      log.warn(`plugin ${id} failed: ${error}`)
      result.failed.push({ id, error })
    }
  }
}

async function loadThirdParty(
  modules: ModuleTable,
  result: PluginBootResult,
  cacheBust: boolean,
): Promise<Array<{ id: string; module: ClientPluginModule }>> {
  const activated: Array<{ id: string; module: ClientPluginModule }> = []
  try {
    const rows = await fetchManifest()
    const base = await getBackendUrl()
    for (const row of rows) {
      try {
        await importBundle(new URL(row.url, base).href, cacheBust)
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e)
        log.warn(`bundle ${row.id} failed: ${error}`)
        result.failed.push({ id: row.id, error })
      }
    }
  } catch (e) {
    // A missing manifest must not take the built-in windows down.
    log.warn(`manifest unavailable: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (pending.length === 0) return activated
  const require = (specifier: string): unknown => {
    if (!(specifier in modules)) throw new Error(`module "${specifier}" is not in the plugin module table`)
    return modules[specifier]
  }
  for (const entry of pending) {
    try {
      activated.push({ id: entry.id, module: entry.factory(require) })
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      log.warn(`plugin ${entry.id} failed: ${error}`)
      result.failed.push({ id: entry.id, error })
    }
  }
  pending.length = 0
  return activated
}

/** Load built-in plugins, then installed bundles, then activate both on one
 *  cordis context. `modules` is the frozen table a bundle's `require` resolves
 *  against; built-ins import their packages directly. */
export async function bootClientPlugins(
  modules: ModuleTable,
  windowName: string,
  options: BootOptions = {},
): Promise<PluginBootResult> {
  const result: PluginBootResult = { loaded: [], failed: [] }
  const builtins: Array<{ id: string; module: ClientPluginModule }> = []

  const settledModules = await Promise.allSettled(options.plugins ?? [])
  for (const [index, settled] of settledModules.entries()) {
    if (settled.status === 'fulfilled') {
      builtins.push({ id: settled.value.name ?? `builtin:${index}`, module: settled.value })
      continue
    }
    const id = `builtin:${index}`
    const error = settled.reason instanceof Error ? settled.reason.message : String(settled.reason)
    log.warn(`builtin ${id} failed: ${error}`)
    result.failed.push({ id, error })
  }

  const thirdParty = options.thirdParty !== false
  const installed = thirdParty ? await loadThirdParty(modules, result, false) : []
  if (builtins.length === 0 && installed.length === 0) return result

  const ctx = new Context()
  ctx.provide('pages', pages)
  ctx.provide('petActions', petActions)
  ctx.provide('petSurfaces', petSurfaces)
  ctx.provide('windows', clientWindows)
  ctx.provide('petTools', petTools)
  ctx.provide('trayItems', trayItems)
  ctx.provide('trayMenuConfig', trayMenuConfig)
  ctx.provide('trayClick', trayClick)
  ctx.provide('slots', slots)
  ctx.provide('windowName', windowName)
  setRemoteContext(ctx)
  await activate(ctx, builtins, result, false)
  await activate(ctx, installed, result, true)
  hostContext = ctx
  bootModules = modules
  bootThirdParty = thirdParty
  log.info(`client plugins loaded=${result.loaded.length} failed=${result.failed.length}`)
  return result
}

/** Retract every installed plugin and apply the current manifest again on the
 *  live context. Built-in windows stay mounted; only `lucky-agent` plugins
 *  reload. Called when the backend announces `plugins:changed`. */
export async function reloadInstalledPlugins(): Promise<PluginBootResult> {
  const result: PluginBootResult = { loaded: [], failed: [] }
  if (!bootThirdParty || bootModules === null || hostContext === null) return result
  for (const { fiber } of installedFibers.reverse()) {
    try {
      await fiber.dispose()
    } catch (e) {
      log.warn(`plugin dispose failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  installedFibers = []
  const entries = await loadThirdParty(bootModules, result, true)
  await activate(hostContext, entries, result, true)
  log.info(`client plugins reloaded loaded=${result.loaded.length} failed=${result.failed.length}`)
  return result
}
