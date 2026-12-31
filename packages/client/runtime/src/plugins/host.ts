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
  /** Start installed bundles after the built-ins are live instead of holding
   *  the first paint behind the manifest fetch + bundle downloads. Windows a
   *  built-in plugin mounts use this; plugin-declared windows must wait. */
  deferThirdParty?: boolean
}

export type ModuleTable = Readonly<Record<string, unknown>>
/** The plugin module table, or a loader for it — the heavy shared barrel table
 *  is only imported when its document actually boots installed bundles. */
export type ModuleTableSource = ModuleTable | (() => Promise<ModuleTable>)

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

/** Validate the manifest wire — dsh's boot-graph boundary: a malformed graph
 *  fails loud instead of booting a partial roster. */
export function parsePluginGraph(raw: unknown): ClientPluginManifest {
  const body = raw as { rev?: unknown; plugins?: unknown } | null
  if (body === null || typeof body !== 'object' || !Array.isArray(body.plugins)) {
    throw new Error('client plugins: manifest must carry a plugins array')
  }
  const plugins: ClientPluginManifestRow[] = []
  for (const value of body.plugins as unknown[]) {
    const row = value as Partial<ClientPluginManifestRow> | null
    if (row === null || typeof row !== 'object'
      || typeof row.id !== 'string' || typeof row.url !== 'string' || typeof row.rev !== 'string') {
      throw new Error('client plugins: manifest row must carry string id/url/rev')
    }
    plugins.push(value as ClientPluginManifestRow)
  }
  return { rev: typeof body.rev === 'string' ? body.rev : '', plugins }
}

async function fetchGraph(): Promise<ClientPluginManifest> {
  const base = await getBackendUrl()
  const res = await fetch(new URL('/client-plugins/manifest.json', base), { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return parsePluginGraph(await res.json())
}

/** What a graph reconciliation does to one row (dsh ClientEntries.reconcile):
 *  unchanged revisions keep their running fiber; only changed rows replace. */
export type PluginReconcileAction = 'keep' | 'add' | 'replace'

export function reconcileActions(
  installed: ReadonlyMap<string, string>,
  rows: readonly ClientPluginManifestRow[],
): { actions: Array<{ row: ClientPluginManifestRow; action: PluginReconcileAction }>; remove: string[] } {
  const wanted = new Set(rows.map(row => row.id))
  const remove = [...installed.keys()].filter(id => !wanted.has(id))
  const actions = rows.map((row) => {
    const rev = installed.get(row.id)
    if (rev === undefined) return { row, action: 'add' as const }
    return { row, action: rev === row.rev ? 'keep' as const : 'replace' as const }
  })
  return { actions, remove }
}

/** dsh's ClientEntryState: page-local installed-plugin sync state. */
export interface InstalledPluginState {
  readonly syncing: boolean
  readonly failures: readonly { readonly id: string; readonly message: string }[]
}

let pluginState: InstalledPluginState = { syncing: false, failures: [] }
const stateListeners = new Set<() => void>()

export const installedPluginState = {
  getSnapshot: (): InstalledPluginState => pluginState,
  subscribe: (listener: () => void): (() => void) => {
    stateListeners.add(listener)
    return () => { stateListeners.delete(listener) }
  },
}

function publishState(state: InstalledPluginState): void {
  pluginState = state
  for (const listener of stateListeners) {
    try {
      listener()
    } catch {
      /* a listener must not break reconciliation */
    }
  }
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface InstalledEntry {
  row: ClientPluginManifestRow
  fiber: Fiber
}

/** Module table source of the live boot; resolved lazily and reused by hot reload. */
let bootModulesSource: ModuleTableSource | null = null
let bootModules: ModuleTable | null = null
let bootThirdParty = false
let thirdPartyTask: Promise<void> | null = null
let bootSettled: Promise<void> = Promise.resolve()
let installedEntries = new Map<string, InstalledEntry>()

async function resolveBootModules(): Promise<ModuleTable> {
  if (bootModules !== null) return bootModules
  if (bootModulesSource === null) throw new Error('plugin module table is not bound')
  bootModules = typeof bootModulesSource === 'function' ? await bootModulesSource() : bootModulesSource
  return bootModules
}

function requireFrom(modules: ModuleTable): (specifier: string) => unknown {
  return (specifier) => {
    if (!(specifier in modules)) throw new Error(`module "${specifier}" is not in the plugin module table`)
    return modules[specifier]
  }
}

/** Swap the rev query while preserving the URL form (dsh client-modules' `atRevision`). */
function withRev(url: string, rev: string): string {
  if (!/[?&]rev=[^&#]*/.test(url)) throw new Error(`client plugin bundle URL ${url} has no revision`)
  return url.replace(/([?&]rev=)[^&#]*/, `$1${encodeURIComponent(rev)}`)
}

type PluginLoader = {
  require: (specifier: string) => unknown
  base: string
}

async function resolveLoader(): Promise<PluginLoader | null> {
  try {
    return { require: requireFrom(await resolveBootModules()), base: await getBackendUrl() }
  } catch (e) {
    log.warn(`plugin module table unavailable: ${failureText(e)}`)
    return null
  }
}

async function activateBuiltins(
  ctx: Context,
  entries: Array<{ id: string; module: ClientPluginModule }>,
  result: PluginBootResult,
): Promise<void> {
  for (const { id, module } of entries) {
    try {
      if (typeof module.apply !== 'function') throw new Error('client plugin has no apply()')
      await ctx.plugin({
        inject: module.inject,
        apply: (pluginCtx: Context) => module.apply(pluginCtx),
      })
      result.loaded.push(id)
    } catch (e) {
      const error = failureText(e)
      log.warn(`plugin ${id} failed: ${error}`)
      result.failed.push({ id, error })
    }
  }
}

/** Fetch and execute one bundle script and return the entry it registered. A
 *  failed fetch/import leaves any running fiber untouched (dsh's reload order:
 *  prefetch first, then tear down). */
async function fetchBundleEntry(row: ClientPluginManifestRow, base: string): Promise<ClientPluginEntry> {
  const mark = pending.length
  try {
    await importBundle(new URL(row.url, base).href)
  } catch (error) {
    pending.length = mark
    throw error
  }
  const added = pending.splice(mark)
  const entry = added.find(item => item.id === row.id)
  if (entry === undefined) {
    const names = added.map(item => item.id).join(', ')
    throw new Error(`bundle ${row.id} registered no plugin entry${names === '' ? '' : ` (registered: ${names})`}`)
  }
  if (typeof entry.factory !== 'function') throw new Error(`bundle ${row.id} has no factory`)
  return entry
}

async function disposeEntry(entry: InstalledEntry): Promise<void> {
  try {
    await entry.fiber.dispose()
  } catch (e) {
    log.warn(`plugin dispose failed: ${failureText(e)}`)
  }
}

/** Replace (or create) one installed entry: the new script is fetched while
 *  the old fiber still serves, then the old fiber is torn down and the new
 *  module activated. A download failure leaves the old entry running. */
async function replaceEntry(ctx: Context, row: ClientPluginManifestRow, loader: PluginLoader): Promise<void> {
  const entry = await fetchBundleEntry(row, loader.base)
  const previous = installedEntries.get(row.id)
  if (previous !== undefined) {
    await disposeEntry(previous)
    installedEntries.delete(row.id)
  }
  const module = entry.factory(loader.require)
  if (typeof module.apply !== 'function') throw new Error('client plugin has no apply()')
  const fiber = await ctx.plugin({
    inject: module.inject,
    apply: (pluginCtx: Context) => module.apply(pluginCtx),
  })
  installedEntries.set(row.id, { row, fiber })
}

async function reconcileGraph(graph: ClientPluginManifest, result: PluginBootResult): Promise<PluginBootResult> {
  const ctx = hostContext
  if (ctx === null) return result
  publishState({ syncing: true, failures: [] })
  const installedRevs = new Map([...installedEntries].map(([id, entry]) => [id, entry.row.rev]))
  const { actions, remove } = reconcileActions(installedRevs, graph.plugins)
  const failures: { id: string; message: string }[] = []
  for (const id of remove) {
    const entry = installedEntries.get(id)
    if (entry === undefined) continue
    await disposeEntry(entry)
    installedEntries.delete(id)
  }
  let loader: PluginLoader | null | undefined
  for (const { row, action } of actions) {
    if (action === 'keep') continue
    if (loader === undefined) loader = await resolveLoader()
    if (loader === null) break
    try {
      await replaceEntry(ctx, row, loader)
      result.loaded.push(row.id)
    } catch (error) {
      const message = failureText(error)
      log.warn(`plugin ${row.id} failed: ${message}`)
      result.failed.push({ id: row.id, error: message })
      failures.push({ id: row.id, message })
    }
  }
  publishState({ syncing: false, failures })
  return result
}

/** First activation of the installed roster; false only when the manifest did
 *  not answer (the deferred path re-reads on the event stream's sync). */
async function installInitial(quiet: boolean, result: PluginBootResult): Promise<boolean> {
  let graph: ClientPluginManifest
  try {
    graph = await fetchGraph()
  } catch (e) {
    // A missing manifest must not take the built-in windows down.
    if (!quiet) log.warn(`manifest unavailable: ${failureText(e)}`)
    return false
  }
  if (graph.plugins.length > 0) await reconcileGraph(graph, result)
  return true
}

let syncQueue: Promise<unknown> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = syncQueue.then(task)
  syncQueue = run.then(() => undefined, () => undefined)
  return run
}

/** Load built-in plugins, then installed bundles, then activate both on one
 *  cordis context. `modules` is the frozen table a bundle's `require` resolves
 *  against (or a loader for it); built-ins import their packages directly. */
export async function bootClientPlugins(
  modules: ModuleTableSource,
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
  hostContext = ctx
  bootModulesSource = modules
  bootModules = null
  bootThirdParty = thirdParty
  thirdPartyTask = null
  let settleBoot!: () => void
  bootSettled = new Promise<void>((resolve) => { settleBoot = resolve })
  installedEntries = new Map()
  pending.length = 0
  publishState({ syncing: false, failures: [] })

  await activateBuiltins(ctx, builtins, result)

  if (thirdParty) {
    if (options.deferThirdParty === true) {
      // Fire once after the built-ins are live; a backend that answers later
      // is picked up by the event stream's `gateway.ready` / `plugins.changed`
      // sync (client-plugins-hmr), never by a timer loop.
      thirdPartyTask = installInitial(true, result).then(() => undefined)
    } else {
      await installInitial(false, result)
    }
  }
  settleBoot()
  log.info(`client plugins loaded=${result.loaded.length} failed=${result.failed.length}`)
  return result
}

/** Reconcile the installed plugin entries against the backend's current graph
 *  (dsh's ClientEntries.sync): added rows load, removed rows dispose, and a
 *  changed rev replaces only its own entry. Called on `plugins.changed` and on
 *  every event-socket (re)connect — the reconnect is the stream's baseline. */
export async function syncInstalledPlugins(): Promise<PluginBootResult> {
  const result: PluginBootResult = { loaded: [], failed: [] }
  if (!bootThirdParty || bootModulesSource === null || hostContext === null) return result
  await bootSettled
  if (thirdPartyTask !== null) await thirdPartyTask.catch(() => undefined)
  return enqueue(async () => {
    try {
      await reconcileGraph(await fetchGraph(), result)
    } catch (error) {
      log.warn(`manifest unavailable: ${failureText(error)}`)
    }
    return result
  })
}

/** Replace one installed entry's code with a rebuilt revision (dsh's
 *  ClientEntries.reload): the rest of the roster keeps running. */
export async function reloadInstalledPlugin(id: string, rev: string): Promise<void> {
  if (!bootThirdParty || bootModulesSource === null || hostContext === null) return
  await bootSettled
  if (thirdPartyTask !== null) await thirdPartyTask.catch(() => undefined)
  await enqueue(async () => {
    const ctx = hostContext
    if (ctx === null) return
    const current = installedEntries.get(id)
    if (current === undefined) {
      // A row this page never created (a graph change it has not seen yet):
      // reconcile against the current manifest, as dsh's reload fallback does.
      try {
        await reconcileGraph(await fetchGraph(), { loaded: [], failed: [] })
      } catch (error) {
        log.warn(`manifest unavailable: ${failureText(error)}`)
      }
      return
    }
    if (current.row.rev === rev) return
    const row: ClientPluginManifestRow = { ...current.row, rev, url: withRev(current.row.url, rev) }
    publishState({ syncing: true, failures: pluginState.failures.filter(failure => failure.id !== id) })
    try {
      const loader = await resolveLoader()
      if (loader === null) throw new Error('plugin module table unavailable')
      await replaceEntry(ctx, row, loader)
      publishState({ syncing: false, failures: pluginState.failures })
    } catch (error) {
      const message = failureText(error)
      log.warn(`plugin ${id} reload failed: ${message}`)
      publishState({
        syncing: false,
        failures: [...pluginState.failures.filter(failure => failure.id !== id), { id, message }],
      })
    }
  })
}
