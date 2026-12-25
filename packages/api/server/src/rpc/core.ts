/** Core provider-layer RPC handlers: plugin lifecycle, theme preference, model
 *  list, agent host control, desktop tray menu and agent-layer updates. Each
 *  method delegates to lucky's packages or the agent contract — never the
 *  connected engine's internals. */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ChangeResult,
  PluginInstallRequestId,
  PluginManager,
} from '@deepseek-ai/dsh-plugin-manager'
import {
  getAgentContext,
  getAgentRuntimeInfo,
  getAgentUpdateProvider,
  isAgentRuntimeReady,
  restartAgentRuntime,
} from '@lucky/agent-runtime'
import { pluginRootPath, searchPlugins, listPlugins } from '@lucky/plugin-manager'
import { builtinLuckyPlugins, invokeTrayItem, listTrayItems } from '@lucky/plugin-host'
import { bus } from '@lucky/events'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'
import { getEffectiveProviders, getGlobalDefaultModel, providersVersion } from '@lucky/providers'
import type { AgentThemeMode, AgentThemeService } from '@lucky/agent-contract'
import { webDistRoot } from '@lucky/api-server/routes/core/web.js'

type Handler = (input: Record<string, unknown>) => unknown

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)

const pluginLog = logger('plugin-manager')
const dshLog = logger('dsh-rpc')
const agentUpdateLog = logger('agent-update')

// ── Plugins ────────────────────────────────────────────────────────

/** The dsh PluginManager of the live host tree (throws while booting/down). */
async function manager(): Promise<PluginManager> {
  const ctx = (await getAgentContext()) as unknown as { pluginManager?: PluginManager }
  if (ctx.pluginManager === undefined) throw new Error('plugin manager unavailable')
  return ctx.pluginManager
}

/** The last install that stopped on pending build scripts — the approval
 *  retry replays the same spec with the approved names. */
let pendingInstall: { spec: string; builds: string[] } | null = null

function pluginFailure(error: unknown, event: string): never {
  pluginLog.warn({ err: errorMessage(error) }, event)
  throw new Error(errorMessage(error))
}

/** A ChangeResult's failure text: dsh's diagnostic, else the package run's
 *  output, else the error code. */
function failureText(result: ChangeResult): string {
  const diagnostic = result.error?.diagnostic ?? ''
  if (diagnostic !== '') return diagnostic
  const output = result.packageResult?.output ?? ''
  if (output !== '') return output
  return result.error?.code ?? 'plugin operation failed'
}

function outputOf(result: ChangeResult | undefined): string {
  return result?.packageResult?.output ?? (result?.error?.diagnostic ?? '')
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

interface BuiltinPlugin {
  id: string
  version?: string
  description?: string
}

/** Every built-in lucky plugin: host-side built-ins mounted by lucky's plugin
 *  host plus the browser built-ins composed into the web build (the roster the
 *  vite build emits beside the web dist). */
function builtinPlugins(): BuiltinPlugin[] {
  const rows: BuiltinPlugin[] = [...builtinLuckyPlugins()]
  const seen = new Set(rows.map(row => row.id))
  const roster = join(webDistRoot(), 'builtin-plugins.json')
  if (existsSync(roster)) {
    try {
      const parsed = JSON.parse(readFileSync(roster, 'utf8')) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const row = item as Partial<BuiltinPlugin>
          if (typeof row.id !== 'string' || seen.has(row.id)) continue
          seen.add(row.id)
          rows.push({
            id: row.id,
            ...(typeof row.version === 'string' ? { version: row.version } : {}),
            ...(typeof row.description === 'string' ? { description: row.description } : {}),
          })
        }
      }
    } catch (e) {
      pluginLog.warn({ err: errorMessage(e) }, 'builtin plugin roster read failed')
    }
  }
  return rows
}

const plugins: Record<string, Handler> = {
  list() {
    return { plugins: listPlugins(), root: pluginRootPath(), builtins: builtinPlugins() }
  },
  async inspect(input) {
    try {
      return { inspection: await (await manager()).inspect(str(input.spec)) }
    } catch (error) {
      pluginFailure(error, 'plugin inspect failed')
    }
  },
  async select(input) {
    const id = str(input.id)
    const enabled = input.enabled === true
    if (id === '') throw new Error('id required')
    try {
      const result = await (await manager()).setBundleEnabled(id, enabled)
      if (result.application === 'failed') throw new Error(failureText(result))
      await applyOutcome(result)
      return { enabled: result.enabled ?? enabled }
    } catch (error) {
      pluginFailure(error, 'plugin select failed')
    }
  },
  builds() {
    return { builds: pendingInstall?.builds ?? [] }
  },
  async allowBuilds(input) {
    const names = Array.isArray(input.names) ? input.names.filter((name): name is string => typeof name === 'string') : []
    if (pendingInstall === null) throw new Error('no pending build scripts')
    try {
      const result = await (await manager()).installBundle(pendingInstall.spec, {
        enabled: true,
        requestId: randomUUID() as PluginInstallRequestId,
        approvedBuilds: names,
      })
      if (result.application === 'failed') {
        const next = result.pendingBuilds ?? []
        pendingInstall = next.length === 0 ? null : { spec: pendingInstall.spec, builds: next }
        return { output: failureText(result), pendingBuilds: next }
      }
      pendingInstall = null
      await applyOutcome(result)
      return { output: outputOf(result), pendingBuilds: [] }
    } catch (error) {
      pluginFailure(error, 'build approval failed')
    }
  },
  async search(input) {
    try {
      return { plugins: await searchPlugins(str(input.q)) }
    } catch (error) {
      pluginFailure(error, 'plugin search failed')
    }
  },
  async installPlugin(input) {
    const spec = str(input.spec)
    const requestId = typeof input.requestId === 'string' && input.requestId !== ''
      ? input.requestId as PluginInstallRequestId
      : undefined
    try {
      const result = await (await manager()).installBundle(spec, {
        enabled: true,
        ...(requestId === undefined ? {} : { requestId }),
      })
      if (result.application === 'failed') {
        const pendingBuilds = result.pendingBuilds ?? []
        if (pendingBuilds.length > 0) {
          pendingInstall = { spec, builds: pendingBuilds }
          return { output: outputOf(result), plugin: null, pendingBuilds }
        }
        pendingInstall = null
        throw new Error(failureText(result))
      }
      pendingInstall = null
      await applyOutcome(result)
      return { output: outputOf(result), bundle: result.bundle ?? null, pendingBuilds: [] }
    } catch (error) {
      pluginFailure(error, 'plugin install failed')
    }
  },
  async removePlugin(input) {
    try {
      const result = await (await manager()).removeBundle(str(input.id))
      if (result.application === 'failed') throw new Error(failureText(result))
      await applyOutcome(result)
      return { output: outputOf(result) }
    } catch (error) {
      pluginFailure(error, 'plugin remove failed')
    }
  },
  async update(input) {
    const id = str(input.id)
    if (id === '') throw new Error('id required')
    try {
      const pm = await manager()
      const listed = await pm.listVersions(id)
      if (listed.status === 'refused') throw new Error(`${listed.problem}: ${listed.reason}`)
      const target = listed.versions.find(version => version.bundle && version.incompatible === undefined)
      if (target === undefined) return { output: `${id} 已是最新版本 ${listed.installed}` }
      const updated = await pm.updateBundle(id, target.version, {
        ...(listed.registry === null ? {} : { registry: listed.registry }),
        requestId: randomUUID() as PluginInstallRequestId,
      })
      if (updated.result.application === 'failed') throw new Error(failureText(updated.result))
      await applyOutcome(updated.result)
      return { output: outputOf(updated.result) || `${updated.from} → ${updated.to}` }
    } catch (error) {
      pluginFailure(error, 'plugin update failed')
    }
  },
  async versions(input) {
    const id = str(input.id)
    if (id === '') throw new Error('id required')
    try {
      const listed = await (await manager()).listVersions(id)
      if (listed.status === 'refused') throw new Error(`${listed.problem}: ${listed.reason}`)
      const versions = listed.versions.map(version => version.version).reverse()
      return { installed: listed.installed, versions, latest: versions.at(-1) ?? null }
    } catch (error) {
      pluginFailure(error, 'plugin versions failed')
    }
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
    try {
      return await provider.prepare(version)
    } catch (error) {
      agentUpdateLog.warn({ err: errorMessage(error), version }, 'agent update prepare failed')
      throw new Error(errorMessage(error))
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
  ...scoped('theme', theme),
  ...scoped('model', model),
  ...scoped('dsh', dsh),
  ...scoped('agentUpdate', agentUpdate),
  ...scoped('tray', tray),
}
