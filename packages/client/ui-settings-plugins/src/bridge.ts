/** Provider-layer bridge to dsh's plugin-manager client.
 *
 *  The Plugins page is dsh's own `PluginManagerPage` rendered from its source
 *  (`@deepseek-ai/dsh-client-ui-plugin-manager`) — the controller, navigation
 *  store, layout, CSS, dictionaries and install/update dialogs are all dsh's.
 *  This module is the seam lucky supplies: it answers dsh's
 *  `remote.pluginManager` / `pluginInventory` / `pluginRegistryProbe` calls
 *  from lucky's RPC (`pluginManager.*`), plugs lucky's locale and theme into
 *  dsh's standard props, and lists lucky's built-in plugins in dsh's built-in
 *  sidebar group. Lucky's only UI additions ride dsh's extension slots
 *  (`plugins.add.actions` for the npm `lucky-agent` search, `plugins.item`
 *  for built-in details). */

import { useCallback, useLayoutEffect, useState, useSyncExternalStore, type FC, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Context as DshHostContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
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

/** dsh's plugin-manager translate seat: its own zh/en dictionaries (every key
 *  the page uses lives in that namespace), falling back to English. */
export function dshTranslator(locale: LocaleId): (key: string, params?: Record<string, unknown>) => string {
  const dict: Partial<Record<string, string>> = locale === 'zh' ? dshZh : dshEn
  const fallback: Partial<Record<string, string>> = dshEn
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

/** dsh's configuration ledger for the built-in group: lucky's built-ins
 *  register no configuration pages, so only their sidebar rows are listed. */
export function builtinLedger(builtins: readonly BuiltinPlugin[]): ConfigLedger {
  return {
    items: builtins.map(row => ({ id: row.id, label: row.id })),
    itemControls: new Set(),
    bundles: new Set(),
    rows: new Set(),
    sections: [],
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
 *  positional signatures mirror the generated dsh remote client. */
function createRemote(): Record<string, unknown> {
  return {
    pluginManager: {
      listBundles: (options?: unknown) => call('pluginManager.listBundles', (options ?? {}) as Record<string, unknown>),
      listPlugins: () => call('pluginManager.listPlugins'),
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
      readBundleDetail: (name: string, language: string, options?: unknown) => call('pluginManager.readBundleDetail', { name, language, ...optionsOf(options) }),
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
  readonly ledger: SnapshotStore<ConfigLedger>
  /** Save the built-in list into the ledger and the item-detail lookup. */
  setBuiltins(list: readonly BuiltinPlugin[]): void
  builtin(id: string): BuiltinPlugin | undefined
  /** Assemble the dsh `PluginManagerPage` props. */
  pageProps(t: unknown, renderSlot: unknown): PluginManagerPageProps
  dispose(): void
}

export function createPluginsBridge(): PluginsBridge {
  const ledger = createSnapshotStore<ConfigLedger>(builtinLedger([]))
  const tabs = constantObservable<readonly { readonly id: string; readonly label: string }[]>([])
  const sections = createSectionLedger()
  const locale = localeObservable()
  const theme = themeObservable()
  const configurations = constantObservable({ view: null })
  const clientSync = constantObservable({ failures: [], syncing: false })
  const dshCtx = {
    remote: createRemote(),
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

  const builtins = new Map<string, BuiltinPlugin>()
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
    ledger,
    setBuiltins(list) {
      builtins.clear()
      for (const row of list) builtins.set(row.id, row)
      ledger.set(builtinLedger(list))
    },
    builtin: id => builtins.get(id),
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
      offWidth()
      controller.dispose()
    },
  }
}
