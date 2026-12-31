/** Provider-layer bridge to dsh's plugin-manager client.
 *
 *  The Plugins page is dsh's own `PluginManagerPage` rendered from its source
 *  (`@deepseek-ai/dsh-client-ui-plugin-manager`) — the controller, navigation
 *  store, layout, CSS, dictionaries and install/update dialogs are all dsh's.
 *  This module is the seam lucky supplies: it answers dsh's
 *  `remote.pluginManager` / `pluginInventory` / `pluginRegistryProbe` calls
 *  from lucky's RPC (`pluginManager.*`), plugs lucky's locale and theme into
 *  dsh's standard props, and lists lucky's built-in plugins as read-only
 *  bundles in a contributed "Built-in" section rendered by dsh's own package
 *  detail view. Overrides of dsh's plugin-manager copy scope the install
 *  dialog to lucky plugins. Lucky's only UI addition rides dsh's extension
 *  slot `plugins.add.actions` (npm `lucky-agent` search). */

import { useCallback, useLayoutEffect, useState, useSyncExternalStore, type FC, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Context as DshHostContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  PluginManagerController,
  type PluginManagerFace,
} from './dsh/manager-store.js'
import { createNavigationStore, MINE_SIDEBAR_WIDTH_STORAGE_KEY } from './dsh/navigation-store.js'
import { createSectionLedger } from './dsh/section-ledger.js'
import type { ConfigLedger } from './dsh/config-ledger.js'
import type { PluginManagerPageProps } from './dsh/PluginManagerPage.js'
import { en as dshEn, zh as dshZh } from './dsh/locales.js'
import { getLocaleSnapshot, subscribeLocale, type LocaleId } from '@lucky/client-runtime/i18n.js'
import { invoke } from '@lucky/client-runtime/remote/index.js'
import { getThemeSnapshot, subscribeTheme } from '@lucky/ui-theme/theme.js'
import { enDict, t as luckyT, zhDict } from './locales.js'

/** One built-in lucky plugin (server plugin-host row or client bundle). */
export interface BuiltinPlugin {
  id: string
  version?: string
  description?: string
}

/** Minimal observable source shape (dsh's HostObservable). */
export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** Selector hook shape dsh's standard props expect. */
export type SelectorHook<T> = <S>(selector: (snapshot: T) => S) => S

/** dsh's locale id for lucky's active locale. */
export function dshLocaleId(locale: LocaleId): string {
  return locale === 'zh' ? 'zh-CN' : 'en'
}

function interpolate(template: string, params: Record<string, unknown> | undefined): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name]
    if (value === undefined) return match
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
    return JSON.stringify(value)
  })
}

/** Lucky's overrides over dsh's plugin-manager copy (`dsh.*` keys in this
 *  package's dictionary): the page installs lucky plugins only, so dsh's
 *  official-plugin presets/examples and DSH-facing wording are replaced. */
function copyOverrides(table: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(table)) {
    if (key.startsWith('dsh.')) out[key.slice(4)] = value
  }
  return out
}

const DSH_TABLES: Record<LocaleId, Partial<Record<string, string>>> = {
  zh: { ...dshZh, ...copyOverrides(zhDict) },
  en: { ...dshEn, ...copyOverrides(enDict) },
}

/** dsh's plugin-manager translate seat: its own zh/en dictionaries with
 *  lucky's overrides layered on top, falling back to English. */
export function dshTranslator(locale: LocaleId): (key: string, params?: Record<string, unknown>) => string {
  const dict = DSH_TABLES[locale]
  const fallback = DSH_TABLES.en
  return (key: string, params?: Record<string, unknown>): string => {
    const template = dict[key] ?? fallback[key]
    return template === undefined ? key : interpolate(template, params)
  }
}

/** Resolve dsh `LocalizedText` through lucky's active locale. */
export function resolveLocalizedText(language: string, text: string | Record<string, string>): string {
  if (typeof text === 'string') return text
  const key = language.toLowerCase().startsWith('zh') ? 'zh' : 'en'
  const entries: Record<string, string | undefined> = text
  return entries[key] ?? entries.en ?? ''
}

/** Lucky's built-in list: server plugin-host rows first, then the client
 *  bundles the web build composed, de-duplicated by package id. */
export function mergeBuiltins(
  server: readonly BuiltinPlugin[],
  client: readonly BuiltinPlugin[],
): BuiltinPlugin[] {
  const seen = new Set<string>()
  const rows: BuiltinPlugin[] = []
  for (const row of [...server, ...client]) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    rows.push(row)
  }
  return rows
}

/** dsh's configuration ledger: empty, so dsh's built-in settings items and
 *  configuration rows never appear on lucky's page. */
const EMPTY_LEDGER: ConfigLedger = {
  items: [],
  itemControls: new Set(),
  bundles: new Set(),
  rows: new Set(),
  sections: [],
}

/** One component row a lucky built-in exposes to dsh's detail view. */
export interface BuiltinBundleRow {
  readonly rowId: string
  readonly moduleName: string
  readonly entryId: string
  readonly meta: { readonly title: string; readonly description?: string }
}

/** dsh `PluginInfo` row for a client-only lucky built-in (the browser module
 *  is running inside this document, so the row reports active). */
export function clientBuiltinPluginInfo(row: BuiltinPlugin): Record<string, unknown> {
  return {
    entryId: clientBuiltinEntryId(row.id),
    moduleName: row.id,
    enabled: true,
    fiberPhase: 'active',
    readOnlyReason: 'unaddressable',
    meta: builtinRowMeta(row),
  }
}

function builtinRowMeta(row: BuiltinPlugin): { title: string; description?: string } {
  return { title: row.id, ...(row.description === undefined || row.description === '' ? {} : { description: row.description }) }
}

const clientBuiltinEntryId = (id: string): string => `lucky-client:${id}`

/** The single component row a bridge-appended (client-side) built-in shows in
 *  dsh's component list; its live `PluginInfo` is appended by `listPlugins`. */
export function builtinBundleRow(row: BuiltinPlugin): BuiltinBundleRow {
  return {
    rowId: row.id,
    moduleName: row.id,
    entryId: clientBuiltinEntryId(row.id),
    meta: builtinRowMeta(row),
  }
}

/** The bundle-shaped row a lucky built-in takes in dsh's controller state
 *  (display-only: never toggled, updated, or uninstalled). */
export interface BuiltinBundle {
  readonly name: string
  readonly official: false
  readonly availability: 'installation'
  readonly version?: string
  readonly description?: string
  readonly meta?: { readonly description: string }
  readonly enabled: true
  readonly installed: true
  readonly removable: false
  readonly readOnlyReason: 'unaddressable'
  readonly rows: readonly BuiltinBundleRow[]
  readonly overrides: readonly never[]
  readonly optional: false
  readonly listedByDefault: true
}

export function builtinBundle(row: BuiltinPlugin): BuiltinBundle {
  return {
    name: row.id,
    official: false,
    availability: 'installation',
    ...(row.version === undefined || row.version === '' ? {} : { version: row.version }),
    ...(row.description === undefined || row.description === ''
      ? {}
      : { description: row.description, meta: { description: row.description } }),
    enabled: true,
    installed: true,
    removable: false,
    readOnlyReason: 'unaddressable',
    rows: [builtinBundleRow(row)],
    overrides: [],
    optional: false,
    listedByDefault: true,
  }
}

/** dsh `BundleDetail` answer for a built-in whose README the backend could
 *  not read (client-only built-ins carry metadata only): a short markdown
 *  document rendered by dsh's own DetailDocument. */
export interface BuiltinDetail {
  readonly status: 'found'
  readonly origin: 'readme'
  readonly path: string
  readonly markdown: string
}

export function builtinDetailMarkdown(row: BuiltinPlugin, language: string): BuiltinDetail {
  const zh = language.toLowerCase().startsWith('zh')
  const lines = [
    `# ${row.id}`,
    '',
    ...(row.description === undefined || row.description === '' ? [] : [row.description, '']),
    ...(row.version === undefined || row.version === '' ? [] : [zh ? `- 版本：\`${row.version}\`` : `- Version: \`${row.version}\``]),
    zh ? '- 来源：lucky 内置插件' : '- Source: built-in lucky plugin',
    '',
    zh
      ? '这是随 Lucky 一起发布的内置插件，只读，无需安装或配置。'
      : 'This built-in plugin ships with Lucky; it is read-only and needs no installation or configuration.',
  ]
  return { status: 'found', origin: 'readme', path: 'README.md', markdown: lines.join('\n') }
}

/** One entry of a contributed Installed workspace section (dsh's shape). */
export interface BuiltinSectionEntry {
  readonly id: string
  readonly label: string
  readonly packageName: string
}

export interface BuiltinSectionSnapshot {
  readonly label: string
  readonly entries: readonly BuiltinSectionEntry[]
  readonly ownedPackages: readonly string[]
}

/** The "Built-in" workspace section: every built-in becomes a package entry
 *  so selecting one opens dsh's native package detail view. */
export function builtinSectionSnapshot(builtins: readonly BuiltinPlugin[], label: string): BuiltinSectionSnapshot {
  return {
    label,
    entries: builtins.map(row => ({ id: row.id, label: row.id, packageName: row.id })),
    ownedPackages: builtins.map(row => row.id),
  }
}

/** Bind one observable source to a React selector hook (dsh's renderer does
 *  the same via uSES; page selectors return stable snapshot slices). */
export function bindHook<T>(source: Observable<T>): SelectorHook<T> {
  const subscribe = (listener: () => void): (() => void) => source.subscribe(listener)
  const read = (): T => source.getSnapshot()
  function useSelector<S>(selector: (snapshot: T) => S): S {
    return useSyncExternalStore(subscribe, () => selector(read()))
  }
  return useSelector
}

function constantObservable<T>(value: T): Observable<T> {
  return { getSnapshot: () => value, subscribe: () => () => {} }
}

const dshLocaleSnapshot = { active: 'en', locales: [], revision: 0 }

function localeObservable(): Observable<{ active: string; locales: readonly unknown[]; revision: number }> {
  let cached = { ...dshLocaleSnapshot, active: 'en', revision: -1 }
  return {
    getSnapshot: () => {
      const current = getLocaleSnapshot()
      if (cached.revision !== current.revision) {
        cached = { active: dshLocaleId(current.locale), locales: [], revision: current.revision }
      }
      return cached
    },
    subscribe: subscribeLocale,
  }
}

interface DshThemeSnapshot {
  readonly active: { readonly id: string; readonly colorScheme: 'light' | 'dark'; readonly tokens: Record<string, string> }
  readonly preference: string
  readonly themes: readonly unknown[]
  readonly revision: number
}

function themeObservable(): Observable<DshThemeSnapshot> {
  let cached: { revision: number; snapshot: DshThemeSnapshot } | undefined
  return {
    getSnapshot: () => {
      const current = getThemeSnapshot()
      if (cached === undefined || cached.revision !== current.revision) {
        cached = {
          revision: current.revision,
          snapshot: {
            active: { id: current.resolved, colorScheme: current.resolved, tokens: {} },
            preference: current.mode,
            themes: [],
            revision: current.revision,
          },
        }
      }
      return cached.snapshot
    },
    subscribe: subscribeTheme,
  }
}

type RemoteFailure = { readonly code: string; readonly message: string; readonly details: Record<string, unknown> }
type RemoteResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: RemoteFailure }

async function call<T>(endpoint: string, input: Record<string, unknown> = {}): Promise<RemoteResult<T>> {
  try {
    return { ok: true, value: await invoke<T>(endpoint, input) }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'gateway/internal',
        message: error instanceof Error ? error.message : String(error),
        details: {},
      },
    }
  }
}

const optionsOf = (options: unknown): Record<string, unknown> =>
  options === undefined ? {} : { options }

/** dsh's `ctx.remote` namespaces, answered through lucky's provider RPC. The
 *  positional signatures mirror the generated dsh remote client. `listBundles`
 *  / `listPlugins` append lucky's client-side built-ins as read-only bundles
 *  and active rows (the backend lists profile lucky plugins plus the host
 *  built-ins); `readBundleDetail` falls back to a built-in's metadata markdown
 *  when the backend has no README document for it. */
function createRemote(builtins: () => readonly BuiltinPlugin[]): Record<string, unknown> {
  return {
    pluginManager: {
      listBundles: async (options?: unknown) => {
        const answer = await call<readonly { readonly name: string }[]>('pluginManager.listBundles', (options ?? {}) as Record<string, unknown>)
        if (!answer.ok) return answer
        const rawNames = (options as { names?: unknown } | undefined)?.names
        const requested = Array.isArray(rawNames) ? new Set<unknown>(rawNames) : undefined
        const present = new Set(answer.value.map(row => row.name))
        const extra = builtins()
          .filter(row => !present.has(row.id) && (requested === undefined || requested.has(row.id)))
          .map(builtinBundle)
        return { ok: true, value: [...answer.value, ...extra] }
      },
      listPlugins: async () => {
        const answer = await call<readonly { readonly moduleName: string }[]>('pluginManager.listPlugins')
        if (!answer.ok) return answer
        const present = new Set(answer.value.map(plugin => plugin.moduleName))
        const extra = builtins().filter(row => !present.has(row.id)).map(clientBuiltinPluginInfo)
        return { ok: true, value: [...answer.value, ...extra] }
      },
      inspect: (spec: string, options?: unknown) => call('pluginManager.inspect', { spec, ...optionsOf(options) }),
      installBundle: (spec: string, options?: unknown) => call('pluginManager.installBundle', { spec, ...optionsOf(options) }),
      cancelInstall: (requestId: string) => call('pluginManager.cancelInstall', { requestId }),
      waitForInstall: (requestId: string) => call('pluginManager.waitForInstall', { requestId }),
      setBundleEnabled: (name: string, enabled: boolean) => call('pluginManager.setBundleEnabled', { name, enabled }),
      setPluginEnabled: (id: string, enabled: boolean) => call('pluginManager.setPluginEnabled', { id, enabled }),
      removeBundle: (name: string) => call('pluginManager.removeBundle', { name }),
      listVersions: (name: string, options?: unknown) => call('pluginManager.listVersions', { name, ...optionsOf(options) }),
      updateBundle: (name: string, version: string, options?: unknown) => call('pluginManager.updateBundle', { name, version, ...optionsOf(options) }),
      registries: () => call('pluginManager.registries'),
      readBundleDetail: async (name: string, language: string, options?: unknown) => {
        const answer = await call<BuiltinDetail | { readonly status: 'none' }>('pluginManager.readBundleDetail', { name, language, ...optionsOf(options) })
        if (answer.ok && answer.value.status === 'found') return answer
        const row = builtins().find(item => item.id === name)
        return row === undefined ? answer : { ok: true, value: builtinDetailMarkdown(row, language) }
      },
    },
    pluginInventory: { list: () => call('pluginInventory.list') },
    pluginRegistryProbe: { fastest: () => call('pluginRegistryProbe.fastest') },
  }
}

/** Portal for dsh's floating widgets (its registry picker anchors to body). */
interface PortalProps {
  readonly children?: ReactNode
  readonly onKeyDown?: (event: KeyboardEvent) => void
  readonly onKeyDownCapture?: (event: KeyboardEvent) => void
}

function LuckyPortal({ children, onKeyDown, onKeyDownCapture }: PortalProps): ReactNode {
  const [layer] = useState(() => {
    const element = document.createElement('div')
    element.setAttribute('data-lucky-document-portal', '')
    element.style.display = 'contents'
    return element
  })
  useLayoutEffect(() => {
    if (!layer.isConnected) document.body.append(layer)
    return () => { layer.remove() }
  }, [layer])
  useLayoutEffect(() => {
    if (onKeyDown === undefined) return undefined
    const listener = (event: KeyboardEvent): void => { onKeyDown(event) }
    document.addEventListener('keydown', listener)
    return () => { document.removeEventListener('keydown', listener) }
  }, [onKeyDown])
  useLayoutEffect(() => {
    if (onKeyDownCapture === undefined) return undefined
    const listener = (event: KeyboardEvent): void => { onKeyDownCapture(event) }
    document.addEventListener('keydown', listener, true)
    return () => { document.removeEventListener('keydown', listener, true) }
  }, [onKeyDownCapture])
  return createPortal(children, layer)
}

function useDocumentPortal(): FC<PortalProps> {
  return LuckyPortal
}

/** Local matchMedia answer, rerendered on change. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const list = window.matchMedia(query)
    list.addEventListener('change', listener)
    return () => { list.removeEventListener('change', listener) }
  }, [query])
  const read = useCallback(() => window.matchMedia(query).matches, [query])
  return useSyncExternalStore(subscribe, read)
}

export interface PluginsBridge {
  readonly controller: PluginManagerController
  readonly face: PluginManagerFace
  /** Save the built-in list: appends them as read-only bundles and publishes
   *  dsh's contributed "Built-in" workspace section. */
  setBuiltins(list: readonly BuiltinPlugin[]): void
  /** Assemble the dsh `PluginManagerPage` props. */
  pageProps(t: unknown, renderSlot: unknown): PluginManagerPageProps
  dispose(): void
}

export function createPluginsBridge(): PluginsBridge {
  let builtinRows: readonly BuiltinPlugin[] = []
  let sectionVersion = 0
  let sectionCache: { key: string; snapshot: BuiltinSectionSnapshot } | undefined
  const sectionListeners = new Set<() => void>()
  const notifySection = (): void => {
    sectionCache = undefined
    for (const listener of [...sectionListeners]) listener()
  }
  const offLocale = subscribeLocale(notifySection)
  const sectionSource = {
    getSnapshot: (): BuiltinSectionSnapshot => {
      const revision = getLocaleSnapshot().revision
      const key = `${String(sectionVersion)}:${String(revision)}`
      if (sectionCache === undefined || sectionCache.key !== key) {
        sectionCache = { key, snapshot: builtinSectionSnapshot(builtinRows, luckyT('group.builtin')) }
      }
      return sectionCache.snapshot
    },
    subscribe: (listener: () => void): (() => void) => {
      sectionListeners.add(listener)
      return () => { sectionListeners.delete(listener) }
    },
  }
  const sections = createSectionLedger()
  const unregisterSection = sections.registry.register({ id: 'builtin', order: 0, source: sectionSource })
  const ledger = constantObservable<ConfigLedger>(EMPTY_LEDGER)
  const tabs = constantObservable<readonly { readonly id: string; readonly label: string }[]>([])
  const locale = localeObservable()
  const theme = themeObservable()
  const configurations = constantObservable({ view: null })
  const clientSync = constantObservable({ failures: [], syncing: false })
  const dshCtx = {
    remote: createRemote(() => builtinRows),
    get: () => undefined,
    locale,
    configForms: { describe: () => configurations, get: () => undefined },
  } as unknown as DshHostContext
  const controller = new PluginManagerController(dshCtx)
  const resolveText = (text: string | Record<string, string>): string =>
    resolveLocalizedText(locale.getSnapshot().active, text)
  const face = controller.inject(ledger, tabs, resolveText)

  const widthMemory = createSnapshotStore<number | null>(null, { persist: { name: MINE_SIDEBAR_WIDTH_STORAGE_KEY } })
  const savedWidth = widthMemory.getSnapshot()
  const navHandle = createNavigationStore(typeof savedWidth === 'number' && Number.isFinite(savedWidth) ? savedWidth : null)
  const nav = navHandle.create()
  let lastWidth = nav.getSnapshot().sidebarWidth
  const offWidth = nav.subscribe(() => {
    const width = nav.getSnapshot().sidebarWidth
    if (width === lastWidth) return
    lastWidth = width
    widthMemory.set(width)
  })

  const hooks = {
    usePluginManager: bindHook(face.hooks.pluginManager),
    useConfigLedger: bindHook(face.hooks.configLedger),
    usePluginTabs: bindHook(face.hooks.pluginTabs),
    useConfigurations: bindHook(face.hooks.configurations),
    useBundleDetails: bindHook(face.hooks.bundleDetails),
    useLocale: bindHook(face.hooks.locale),
    useSections: bindHook(sections.source),
    useClientSync: bindHook(clientSync),
    useTheme: bindHook(theme),
    useStore: bindHook(nav),
  }

  return {
    controller,
    face,
    setBuiltins(list) {
      builtinRows = list
      sectionVersion += 1
      notifySection()
      if (controller.getSnapshot().status !== 'idle') void controller.load()
    },
    pageProps(t, renderSlot) {
      return {
        ...face,
        ...hooks,
        actions: nav.actions,
        t,
        renderSlot,
        renderFactorySlot: () => null,
        useDocumentPortal,
        useMediaQuery,
        retryClient: () => undefined,
      }
    },
    dispose() {
      unregisterSection()
      offLocale()
      offWidth()
      controller.dispose()
    },
  }
}
