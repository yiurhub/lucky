/** Core provider-layer RPC handlers: plugin lifecycle, theme preference, model
 *  list, agent host control, desktop tray menu and agent-layer updates. Each
 *  method delegates to lucky's packages or the agent contract — never the
 *  connected engine's internals. */
import type {
  ChangeResult,
  InstallBundleOptions,
  InspectOptions,
  ListVersionsOptions,
  PluginInstallRequestId,
  PluginManager,
  PluginSpecInspection,
  UpdateBundleOptions,
} from '@deepseek-ai/dsh-plugin-manager'
import {
  getAgentContext,
  getAgentRuntimeInfo,
  getAgentUpdateProvider,
  isAgentRuntimeReady,
  restartAgentRuntime,
} from '@lucky/agent-runtime'
import {
  isLuckyPluginDir,
  isLuckyRegistryPlugin,
  listPlugins,
  pluginRootPath,
  readBuiltinReadme,
  searchPlugins,
} from '@lucky/plugin-manager'
import { builtinLuckyPlugins, invokeTrayItem, listTrayItems } from '@lucky/plugin-host'
import { bus } from '@lucky/events'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'
import { getEffectiveProviders, getGlobalDefaultModel, providersVersion } from '@lucky/providers'
import type {
  AgentLocaleService,
  AgentThemeMode,
  AgentThemeService,
  AgentUpdatePreparation,
  AgentUpdateProgress,
} from '@lucky/agent-contract'
import {
  AGENT_UPDATE_PROGRESS_EVENT,
  type DesktopAgentUpdateProgress,
} from '@lucky/contracts/update.js'

type Handler = (input: Record<string, unknown>) => unknown

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)

const pluginLog = logger('plugin-manager')
const dshLog = logger('dsh-rpc')
const agentUpdateLog = logger('agent-update')

// ── Plugins ────────────────────────────────────────────────────────

/** The dsh host context surface lucky's plugin RPCs delegate to: dsh's own
 *  PluginManager and its companion remote services. */
interface DshPluginHost {
  pluginManager?: PluginManager
  pluginInventory?: { list(): Promise<unknown> }
  pluginRegistryProbe?: { fastest(): Promise<string | null> }
  get?: (name: string) => unknown
  on?: (event: string, listener: (payload: unknown) => void) => () => void
}

const relayedHosts = new WeakSet()

/** Forward dsh's full install/update events onto lucky's bus. The console's
 *  dsh plugin page consumes the exact chunk/progress payloads (command line,
 *  registry attempts, update steps); the legacy reduced relay in plugin-host
 *  stays for outside listeners. One subscription per host tree lifetime. */
function relayPluginEvents(ctx: DshPluginHost): void {
  if (relayedHosts.has(ctx) || typeof ctx.on !== 'function') return
  relayedHosts.add(ctx)
  ctx.on('plugin-manager/install-state', (progress) => { bus.emit('plugin-manager:install-progress', progress) })
  ctx.on('plugin-manager/install-log', (chunk) => { bus.emit('plugin-manager:install-chunk', chunk) })
  ctx.on('plugin-manager/update-state', (progress) => { bus.emit('plugin-manager:update-progress', progress) })
}

/** The live dsh host context (throws while booting/down). */
async function host(): Promise<DshPluginHost> {
  const ctx = (await getAgentContext()) as unknown as DshPluginHost
  relayPluginEvents(ctx)
  return ctx
}

function serviceOf(ctx: DshPluginHost, key: string): unknown {
  const direct = (ctx as unknown as Record<string, unknown>)[key]
  return direct ?? ctx.get?.(key)
}

/** The dsh PluginManager of the live host tree (throws while booting/down). */
async function manager(): Promise<PluginManager> {
  const pm = serviceOf(await host(), 'pluginManager') as PluginManager | undefined
  if (pm === undefined) throw new Error('plugin manager unavailable')
  return pm
}

function pluginFailure(error: unknown, event: string): never {
  pluginLog.warn({ err: errorMessage(error) }, event)
  throw new Error(errorMessage(error))
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined

const required = (value: unknown, name: string): string => {
  const text = str(value)
  if (text === '') throw new Error(`${name} required`)
  return text
}

/** Restart the host tree when dsh could not apply the change live (no-hmr
 *  profiles apply every profile change at the next start). */
async function applyOutcome(result: ChangeResult): Promise<void> {
  if (result.application !== 'restart-required' || !isAgentRuntimeReady()) return
  try {
    await restartAgentRuntime()
  } catch (e) {
    pluginLog.warn({ err: errorMessage(e) }, 'host restart after plugin change failed')
  }
}

const LUCKY_FACE_MISSING = 'the package does not declare a lucky plugin face (a lucky manifest field or the lucky-agent keyword)'

/** dsh's inspection accepts any dsh bundle; lucky's plugin page only offers
 *  lucky plugins. Registry and local-path specs are verified before the
 *  dialog offers install; git/tarball specs carry no manifest until pnpm
 *  fetches them and are verified (and rolled back) by `installBundle`. */
async function inspectLuckyPlugin(
  pm: PluginManager,
  spec: string,
  inspection: PluginSpecInspection,
): Promise<PluginSpecInspection> {
  if (inspection.status === 'refused') return inspection
  const refused = (problem: Extract<PluginSpecInspection, { status: 'refused' }>['problem'], reason: string): PluginSpecInspection =>
    ({ status: 'refused', problem, reason })
  if (inspection.kind === 'path') {
    const dir = spec.replace(/^(?:file|link):/i, '')
    return isLuckyPluginDir(dir) ? inspection : refused('not-a-bundle', LUCKY_FACE_MISSING)
  }
  if (inspection.kind === 'registry') {
    if (inspection.name === undefined || inspection.version === undefined) return refused('unknown', LUCKY_FACE_MISSING)
    try {
      const registry = inspection.registry ?? (await pm.registries()).resolved
      return await isLuckyRegistryPlugin(inspection.name, inspection.version, registry)
        ? inspection
        : refused('not-a-bundle', LUCKY_FACE_MISSING)
    } catch (error) {
      return refused('network', errorMessage(error))
    }
  }
  return inspection
}

interface BuiltinPlugin {
  id: string
  version?: string
  description?: string
}

/** Built-in lucky plugins mounted by lucky's plugin host. */
function builtinPlugins(): BuiltinPlugin[] {
  return [...builtinLuckyPlugins()]
}

/** Lucky's own plugin listing and npm search (the dsh-shaped lifecycle calls
 *  live under the `pluginManager.*` namespace). */
const plugins: Record<string, Handler> = {
  list() {
    return { plugins: listPlugins(), root: pluginRootPath(), builtins: builtinPlugins() }
  },
  async search(input) {
    try {
      return { plugins: await searchPlugins(str(input.q)) }
    } catch (error) {
      pluginFailure(error, 'plugin search failed')
    }
  },
}

type PluginInfoRow = Awaited<ReturnType<PluginManager['listPlugins']>>[number]

const syntheticEntryId = (id: string): string => `lucky-synthetic:${id}`

function rowMeta(row: { id: string; description?: string }): { title: string; description?: string } {
  return { title: row.id, ...(row.description === undefined ? {} : { description: row.description }) }
}

/** Whether a Loader entry belongs to a built-in module (`id` or a subpath). */
function isBuiltinModule(ids: ReadonlySet<string>, moduleName: string): boolean {
  for (const id of ids) {
    if (moduleName === id || moduleName.startsWith(`${id}/`)) return true
  }
  return false
}

/** dsh bundle rows for a built-in: the host inventory entries executing its
 *  module, or one synthetic active row when the inventory has none. */
function builtinBundleRows(row: { id: string; description?: string }, inventory: readonly PluginInfoRow[]): unknown[] {
  const live = inventory.filter(plugin => plugin.moduleName === row.id || plugin.moduleName.startsWith(`${row.id}/`))
  if (live.length === 0) {
    return [{ rowId: row.id, moduleName: row.id, entryId: syntheticEntryId(row.id), meta: rowMeta(row) }]
  }
  return live.map(plugin => ({
    rowId: 'patchId' in plugin && typeof plugin.patchId === 'string' ? plugin.patchId : plugin.moduleName,
    moduleName: plugin.moduleName,
    entryId: plugin.entryId,
    meta: plugin.meta ?? rowMeta(row),
  }))
}

/** The host inventory as dsh's page sees it: lucky built-ins (and their
 *  rows) are pinned read-only, and a built-in with no Loader entry gets a
 *  synthetic active entry matching its synthetic component row. */
function annotatePluginInventory(
  inventory: readonly PluginInfoRow[],
  builtins: readonly BuiltinPlugin[],
  clientOnly: readonly { id: string; description?: string }[],
): unknown[] {
  const builtinIds = new Set(builtins.map(row => row.id))
  const annotated = inventory.map((plugin) => {
    if (!isBuiltinModule(builtinIds, plugin.moduleName)) return plugin
    const { patchId: _patchId, ...rest } = plugin
    return { ...rest, readOnlyReason: 'unaddressable' as const }
  })
  const entries: unknown[] = [...annotated]
  const present = new Set(annotated.map(plugin => plugin.moduleName))
  const hasEntry = (id: string): boolean => present.has(id) || [...present].some(name => name.startsWith(`${id}/`))
  for (const row of builtins) {
    if (hasEntry(row.id)) continue
    entries.push({
      entryId: syntheticEntryId(row.id),
      moduleName: row.id,
      enabled: true,
      fiberPhase: 'active',
      readOnlyReason: 'unaddressable',
      meta: rowMeta(row),
    })
  }
  for (const row of clientOnly) {
    if (hasEntry(row.id)) continue
    entries.push({
      entryId: syntheticEntryId(row.id),
      moduleName: row.id,
      enabled: true,
      fiberPhase: 'active',
      readOnlyReason: 'unaddressable',
      meta: rowMeta(row),
    })
  }
  return entries
}

/** Provider-layer pass-through to dsh's PluginManager — the same service the
 *  dsh web client's PluginManagerPage drives through its `pluginManager`
 *  Remote. The bundle listing is narrowed to lucky's plugins and built-ins so
 *  the page shows lucky's plugin list; every other call keeps dsh's exact
 *  result shape (inspect, ChangeResult, versions, update result, ...). */
const pluginManager: Record<string, Handler> = {
  async listBundles(input) {
    const pm = await manager()
    const options = asRecord(input)
    const requested = Array.isArray(options?.names)
      ? new Set(options.names.filter((name): name is string => typeof name === 'string'))
      : undefined
    const include = (name: string): boolean => requested === undefined || requested.has(name)
    const luckyPlugins = listPlugins().filter(plugin => include(plugin.id))
    const listed = await pm.listBundles(requested === undefined ? undefined : { names: [...requested] })
    const byName = new Map(listed.map(bundle => [bundle.name, bundle]))
    const builtins = builtinPlugins().filter(row => include(row.id))
    const missingBuiltins = builtins.filter(row => !luckyPlugins.some(plugin => plugin.id === row.id))
    const needsInventory = missingBuiltins.length > 0
      || luckyPlugins.some(plugin => plugin.bundlePatches === undefined || plugin.bundlePatches.length === 0)
    const inventory = needsInventory ? await pm.listPlugins() : []
    const bundles: unknown[] = luckyPlugins.map((plugin) => {
      const bundle = byName.get(plugin.id)
      if (bundle !== undefined && plugin.bundlePatches !== undefined && plugin.bundlePatches.length > 0) return bundle
      // A browser-only lucky plugin declares no dsh bundle patch, so dsh's
      // bundle listing omits it; list it read-only from lucky's own faces.
      const subject = { id: plugin.id, ...(plugin.description === undefined ? {} : { description: plugin.description }) }
      return {
        name: plugin.id,
        official: false,
        availability: 'profile' as const,
        version: plugin.version,
        ...(plugin.description === undefined ? {} : {
          description: plugin.description,
          meta: { description: plugin.description },
        }),
        enabled: true,
        installed: true,
        removable: false,
        readOnlyReason: 'unaddressable' as const,
        rows: builtinBundleRows(subject, inventory),
        overrides: [],
        optional: false,
        listedByDefault: true,
        source: plugin.spec,
      }
    })
    for (const row of missingBuiltins) {
      bundles.push({
        name: row.id,
        official: false,
        availability: 'installation' as const,
        ...(row.version === undefined ? {} : { version: row.version }),
        ...(row.description === undefined ? {} : { description: row.description, meta: { description: row.description } }),
        enabled: true,
        installed: true,
        removable: false,
        readOnlyReason: 'unaddressable' as const,
        rows: builtinBundleRows(row, inventory),
        overrides: [],
        optional: false,
        listedByDefault: true,
      })
    }
    return bundles
  },
  async listPlugins() {
    const inventory = await (await manager()).listPlugins()
    const builtins = builtinPlugins()
    const clientOnly = listPlugins()
      .filter(plugin => plugin.bundlePatches === undefined || plugin.bundlePatches.length === 0)
      .map(plugin => ({ id: plugin.id, ...(plugin.description === undefined ? {} : { description: plugin.description }) }))
    return annotatePluginInventory(inventory, builtins, clientOnly)
  },
  async inspect(input) {
    const spec = required(input.spec, 'spec')
    const options = asRecord(input.options) as InspectOptions | undefined
    const pm = await manager()
    return inspectLuckyPlugin(pm, spec, await pm.inspect(spec, options))
  },
  async installBundle(input) {
    const spec = required(input.spec, 'spec')
    const options = asRecord(input.options) as InstallBundleOptions | undefined
    const pm = await manager()
    const result = await pm.installBundle(spec, options)
    if (result.bundle !== undefined && result.application !== 'failed' && result.application !== 'cancelled'
      && !listPlugins().some(plugin => plugin.id === result.bundle)) {
      // Git/tarball specs (or a raced direct call) can install any dsh
      // bundle; lucky's page refuses non-lucky packages and removes one pnpm
      // already placed in the profile.
      pluginLog.warn({ spec, bundle: result.bundle }, 'refused non-lucky plugin install')
      let removal: ChangeResult | undefined
      let rollbackError: unknown
      try {
        removal = await pm.removeBundle(result.bundle)
      } catch (error) {
        rollbackError = error
      }
      if (removal !== undefined) await applyOutcome(removal)
      const diagnostic = rollbackError === undefined
        ? `Not a lucky plugin; ${result.bundle} was removed (${LUCKY_FACE_MISSING}).`
        : `Not a lucky plugin; removing ${result.bundle} failed: ${errorMessage(rollbackError)} (${LUCKY_FACE_MISSING}).`
      return {
        ...result,
        changed: false,
        application: 'failed' as const,
        stage: 'install' as const,
        bundle: undefined,
        enabled: undefined,
        error: { code: 'operation-error' as const, diagnostic },
      }
    }
    await applyOutcome(result)
    return result
  },
  async cancelInstall(input) {
    const requestId = required(input.requestId, 'requestId') as PluginInstallRequestId
    return (await manager()).cancelInstall(requestId)
  },
  async waitForInstall(input) {
    const requestId = required(input.requestId, 'requestId') as PluginInstallRequestId
    return (await manager()).waitForInstall(requestId)
  },
  async setBundleEnabled(input) {
    const name = required(input.name, 'name')
    const result = await (await manager()).setBundleEnabled(name, input.enabled === true)
    await applyOutcome(result)
    return result
  },
  async setPluginEnabled(input) {
    const id = required(input.id, 'id') as Parameters<PluginManager['setPluginEnabled']>[0]
    const result = await (await manager()).setPluginEnabled(id, input.enabled === true)
    await applyOutcome(result)
    return result
  },
  async removeBundle(input) {
    const name = required(input.name, 'name')
    const result = await (await manager()).removeBundle(name)
    await applyOutcome(result)
    return result
  },
  async listVersions(input) {
    const name = required(input.name, 'name')
    const options = asRecord(input.options) as ListVersionsOptions | undefined
    return (await manager()).listVersions(name, options)
  },
  async updateBundle(input) {
    const name = required(input.name, 'name')
    const version = required(input.version, 'version')
    const options = asRecord(input.options) as UpdateBundleOptions | undefined
    const result = await (await manager()).updateBundle(name, version, options)
    await applyOutcome(result.result)
    return result
  },
  async registries() {
    return (await manager()).registries()
  },
  async readBundleDetail(input) {
    const name = required(input.name, 'name')
    const language = str(input.language) || 'en'
    if (builtinPlugins().some(row => row.id === name)) {
      const detail = readBuiltinReadme(name, language)
      return detail === undefined
        ? { status: 'none' as const }
        : { status: 'found' as const, origin: 'readme' as const, path: detail.path, markdown: detail.markdown }
    }
    const options = asRecord(input.options) as Parameters<PluginManager['readBundleDetail']>[2]
    return (await manager()).readBundleDetail(name, language, options)
  },
}

const pluginInventory: Record<string, Handler> = {
  async list() {
    const svc = serviceOf(await host(), 'pluginInventory') as { list(): Promise<unknown> } | undefined
    if (svc === undefined) throw new Error('plugin inventory unavailable')
    return svc.list()
  },
}

const pluginRegistryProbe: Record<string, Handler> = {
  async fastest() {
    const svc = serviceOf(await host(), 'pluginRegistryProbe') as { fastest(): Promise<string | null> } | undefined
    return svc === undefined ? null : svc.fastest()
  },
}

// ── Theme ──────────────────────────────────────────────────────────

function modeOf(value: unknown): AgentThemeMode | null {
  return value === 'light' || value === 'dark' || value === 'system' ? value : null
}

/** The engine's theme setting; absent while the engine boots or when the
 *  integration has no theme setting of its own. */
async function themeSync(): Promise<AgentThemeService | undefined> {
  if (!isAgentRuntimeReady()) return undefined
  try {
    return (await getAgentContext()).themeSync
  } catch {
    return undefined
  }
}

const theme: Record<string, Handler> = {
  async get() {
    const engine = await themeSync()
    const mode = engine ? await engine.read() : null
    return { mode }
  },
  async set(input) {
    const mode = modeOf(input.mode)
    if (mode === null) throw new Error('mode must be light, dark, or system')
    const engine = await themeSync()
    if (!engine) throw new Error('agent theme setting unavailable')
    // Every window follows the same bus event first; the settings write settles
    // behind it instead of gating the switch.
    bus.emit('theme:changed', { mode })
    const synced = await engine.write(mode)
    return { mode, synced }
  },
}

// ── Locale ─────────────────────────────────────────────────────────

/** BCP 47-style language tag accepted by the engine's locale setting. */
const LOCALE_ID_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u

function localeOf(value: unknown): string | null {
  return typeof value === 'string' && LOCALE_ID_PATTERN.test(value) ? value : null
}

/** The engine's locale setting; absent while the engine boots or when the
 *  integration has no locale setting of its own. */
async function localeSync(): Promise<AgentLocaleService | undefined> {
  if (!isAgentRuntimeReady()) return undefined
  try {
    return (await getAgentContext()).localeSync
  } catch {
    return undefined
  }
}

const locale: Record<string, Handler> = {
  async get() {
    const engine = await localeSync()
    const value = engine ? await engine.read() : null
    return { locale: value }
  },
  async set(input) {
    const next = localeOf(input.locale)
    if (next === null) throw new Error('locale must be a BCP 47-style tag')
    const engine = await localeSync()
    if (!engine) throw new Error('agent locale setting unavailable')
    // Every window follows the same bus event first; the settings write settles
    // behind it instead of gating the switch.
    bus.emit('locale:changed', { locale: next })
    const synced = await engine.write(next)
    return { locale: next, synced }
  },
}

// ── Model list ─────────────────────────────────────────────────────

interface ModelListSnapshot {
  version: number
  providers: ReturnType<typeof getEffectiveProviders>
  models: Array<{
    id: string
    provider: string
    contextWindow: number
    maxTokens: number
    displayName?: string
  }>
}
let modelListSnapshot: ModelListSnapshot | undefined

const model: Record<string, Handler> = {
  list() {
    const providers = getEffectiveProviders()
    const version = providersVersion()
    if (modelListSnapshot?.version === version && modelListSnapshot.providers === providers) {
      return { defaultModel: getGlobalDefaultModel(), models: modelListSnapshot.models }
    }
    const models: ModelListSnapshot['models'] = []
    for (const [providerName, provider] of Object.entries(providers)) {
      for (const entry of provider.models) {
        // Drop models that declare a modality but not text — tts/image/audio-only
        // entries must never surface as selectable chat models. A model with no
        // declared input is assumed text-capable (the common chat case).
        if (entry.input.length > 0 && !entry.input.includes('text')) continue
        models.push({
          id: `${providerName}/${entry.id}`,
          provider: providerName,
          contextWindow: entry.contextWindow ?? 0,
          maxTokens: entry.maxTokens ?? 0,
          displayName: entry.name,
        })
      }
    }
    modelListSnapshot = { version, providers, models }
    return { defaultModel: getGlobalDefaultModel(), models }
  },
}

// ── Agent host ─────────────────────────────────────────────────────

const dsh: Record<string, Handler> = {
  info() {
    return getAgentRuntimeInfo()
  },
  /** The engine's model catalog — the provider-grouped list its picker renders,
   *  so the console offers exactly the routes the connected agent serves.
   *  `null` while the host is down: an unavailable catalog must not read as an
   *  empty one. Live (provider failures included) — uncached. */
  async modelCatalog() {
    if (!isAgentRuntimeReady()) return { catalog: null }
    try {
      const svc = (await getAgentContext()).modelCatalog
      if (svc === undefined) return { catalog: null }
      return { catalog: await svc.catalog() }
    } catch (e) {
      dshLog.warn({ err: errorMessage(e) }, 'model catalog read failed')
      return { catalog: null }
    }
  },
  /** Reboot the agent runtime without touching the lucky process. */
  async restart() {
    try {
      await restartAgentRuntime()
      return getAgentRuntimeInfo()
    } catch (e) {
      dshLog.error({ err: errorMessage(e) }, 'dsh host restart failed')
      throw new Error(errorMessage(e))
    }
  },
}

// ── Agent updates ──────────────────────────────────────────────────

function agentUpdateProvider() {
  const provider = getAgentUpdateProvider()
  if (provider === undefined) throw new Error('agent update provider unavailable')
  return provider
}

/** One staging operation at a time: a repeated prepare joins the running
 *  transfer instead of writing a second copy into the same staging directory. */
let preparingAgentUpdate: { readonly version: string; readonly promise: Promise<AgentUpdatePreparation> } | undefined

const agentUpdate: Record<string, Handler> = {
  get() {
    const provider = getAgentUpdateProvider()
    if (provider === undefined) return { available: false }
    const info = provider.info()
    return { available: true, id: info.id, version: info.version }
  },
  async check(input) {
    const provider = agentUpdateProvider()
    const channel = typeof input.channel === 'string' && input.channel !== '' ? input.channel : undefined
    try {
      return await provider.check(channel === undefined ? {} : { channel })
    } catch (error) {
      agentUpdateLog.warn({ err: errorMessage(error) }, 'agent update check failed')
      throw new Error(errorMessage(error))
    }
  },
  async prepare(input) {
    const provider = agentUpdateProvider()
    const version = str(input.version)
    if (version === '') throw new Error('version required')
    if (preparingAgentUpdate !== undefined) {
      if (preparingAgentUpdate.version !== version) {
        throw new Error(`agent update: ${preparingAgentUpdate.version} is already being prepared`)
      }
      return preparingAgentUpdate.promise
    }
    const id = provider.info().id
    let lastPercent = -1
    let lastEmit = 0
    const emit = (progress: AgentUpdateProgress): void => {
      const percent = Math.max(0, Math.min(100, progress.percent))
      if (percent === lastPercent) return
      const now = Date.now()
      if (percent < 100 && now - lastEmit < 100) return
      lastPercent = percent
      lastEmit = now
      const payload: DesktopAgentUpdateProgress = {
        id,
        version,
        percent,
        ...(progress.done === undefined ? {} : { done: progress.done }),
        ...(progress.total === undefined ? {} : { total: progress.total }),
      }
      bus.emit(AGENT_UPDATE_PROGRESS_EVENT, payload)
    }
    const promise = provider.prepare(version, { onProgress: emit }).catch((error: unknown) => {
      agentUpdateLog.warn({ err: errorMessage(error), version }, 'agent update prepare failed')
      throw new Error(errorMessage(error))
    })
    preparingAgentUpdate = { version, promise }
    try {
      return await promise
    } finally {
      if (preparingAgentUpdate.promise === promise) preparingAgentUpdate = undefined
    }
  },
  async apply(input) {
    const provider = agentUpdateProvider()
    const version = str(input.version)
    if (version === '') throw new Error('version required')
    try {
      return await provider.apply(version)
    } catch (error) {
      agentUpdateLog.warn({ err: errorMessage(error), version }, 'agent update apply failed')
      throw new Error(errorMessage(error))
    }
  },
}

// ── Tray ───────────────────────────────────────────────────────────

const tray: Record<string, Handler> = {
  menu() {
    return { items: listTrayItems() }
  },
  async click(input) {
    const id = str(input.id)
    if (id === '') throw new Error('id required')
    const invoked = await invokeTrayItem(id)
    if (!invoked) throw new Error('not found')
    return { ok: true }
  },
}

const scoped = (prefix: string, methods: Record<string, Handler>): Record<string, Handler> =>
  Object.fromEntries(Object.entries(methods).map(([method, handler]) => [`${prefix}.${method}`, handler]))

export const handlers: Record<string, Handler> = {
  ...scoped('plugins', plugins),
  ...scoped('pluginManager', pluginManager),
  ...scoped('pluginInventory', pluginInventory),
  ...scoped('pluginRegistryProbe', pluginRegistryProbe),
  ...scoped('theme', theme),
  ...scoped('locale', locale),
  ...scoped('model', model),
  ...scoped('dsh', dsh),
  ...scoped('agentUpdate', agentUpdate),
  ...scoped('tray', tray),
}
