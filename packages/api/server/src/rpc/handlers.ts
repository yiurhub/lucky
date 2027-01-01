/** Provider-layer method handlers behind the client RPC surface. Every method
 *  delegates to the engine-neutral agent contract or lucky's own packages —
 *  the connected agent implementation (dsh by default) sits behind those
 *  contract services and is never addressed directly by the client. */
import { errorMessage } from '@lucky/util-core/errors.js'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'
import type {
  AgentProviderDiscoveryRequest,
  AgentProviderUsageResult,
  AgentSkillDefinition,
  AgentSkillOrigin,
  AgentSkillRow,
  AgentSkillStoreService,
  AgentToolCatalogService,
  AgentToolRow,
} from '@lucky/agent-contract'
import * as skillPackage from '@lucky/skill'
import { parseSkillFrontmatter } from '@lucky/skill/frontmatter.js'
import type { SkillBundle } from '@lucky/skill/sources/types.js'
import * as registry from '@lucky/registry'
import {
  addAgentMcpServer,
  listAgentMcpServers,
  removeAgentMcpServer,
  restartAgentMcpServers,
  setAgentMcpServerEnabled,
  startAgentMcpAuthorization,
  updateAgentMcpServer,
  type AddBody,
} from '@lucky/mcp/index.js'
import { dispatch, EVENTS } from '@lucky/events'
import {
  addProvider,
  catalogDetail,
  deleteProvider,
  discoverProviderModels,
  fetchCatalogCached,
  getEffectiveProvider,
  getEffectiveProviders,
  getGlobalDefaultModel,
  providersVersion,
  searchCatalog,
  setGlobalDefaultModel,
  setProviderMeta,
  updateProvider,
} from '@lucky/providers'
import { queryProviderUsage } from '@lucky/providers/usage-query.js'
import type { ProviderPresetItem } from '@lucky/providers/presets.js'
import {
  effectiveSources,
  getRegistryAdapter,
  registeredRegistryAdapters,
  type ProviderDetailRow,
  type ProviderIconItem,
  type RegistryAdapterRegistration,
} from '@lucky/registry'
import type { UsageScript } from '@lucky/settings'
import logger from '@lucky/util-core/logger.js'
import { usageMethods } from './usage.js'
import { getDefaultCwd, loadConfig, reloadConfig, writeConfig } from '@lucky/settings/store.js'
import { resolveSessionCwd } from '@lucky/session/cwd.js'
import { listManageableSources, registryAdapterCatalog, setManageableSources } from '@lucky/registry'

const log = logger('rpc')

type Handler = (input: Record<string, unknown>) => unknown

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)
const pageInt = (v: unknown, fallback: number): number => {
  const text = typeof v === 'string' || typeof v === 'number' ? String(v) : ''
  return Number.parseInt(text, 10) || fallback
}

async function agent(): Promise<Awaited<ReturnType<typeof getAgentContext>>> {
  if (!isAgentRuntimeReady()) throw new Error('agent runtime not ready')
  return getAgentContext()
}

async function skillStore(): Promise<AgentSkillStoreService> {
  const svc = (await agent()).skillStore
  if (!svc) throw new Error('agent runtime has no skill store')
  return svc
}

async function toolCatalog(): Promise<AgentToolCatalogService> {
  const svc = (await agent()).toolCatalog
  if (!svc) throw new Error('agent runtime has no tool catalog')
  return svc
}

// ── Skills ─────────────────────────────────────────────────────────

/** A managed row's upstream: explicit sidecar id/registry when recorded, else
 *  derived from a legacy `owner/repo` source and the skill name. */
function skillOrigin(row: AgentSkillRow): AgentSkillOrigin | undefined {
  if (!row.managed) return undefined
  return row.upstream?.id ? row.upstream : skillPackage.deriveSkillOrigin(row.source, row.name)
}

function skillRow(row: AgentSkillRow): Record<string, unknown> {
  const upstream = skillOrigin(row)
  return {
    ...row,
    ...(upstream ? { upstream } : {}),
    origin: row.managed ? 'user' : (row.origin ?? row.source),
    properties: { name: row.name, description: row.description },
    body: row.managed ? (row.body ?? '') : '',
    ...(row.managed
      ? { invocation: { modelInvocable: row.enabled, userInvocable: row.enabled }, provider: 'lucky', managed: true }
      : {}),
  }
}

function skillDetail(def: AgentSkillDefinition): Record<string, unknown> {
  const { content, ...row } = def
  const properties = { name: row.name, description: row.description }
  if (row.managed) {
    const upstream = skillOrigin(row)
    const { invocation: _invocation, body: _body, ...rest } = row
    return { ...rest, ...(upstream ? { upstream } : {}), origin: 'user', properties, body: content, provider: 'lucky', managed: true }
  }
  return { ...row, origin: row.origin ?? row.source, properties, body: content }
}

const PREVIEW_MAX_BYTES = 64 * 1024
const BINARY_EXT = /\.(png|jpe?g|gif|webp|avif|ico|bmp|pdf|zip|gz|tar|7z|exe|dll|so|dylib|bin|woff2?|ttf|otf|eot|mp3|mp4|wav|ogg|webm)$/i
const NUL = String.fromCharCode(0)
function previewFile(f: { path: string; contents: string }): { path: string; contents?: string } {
  return BINARY_EXT.test(f.path) || f.contents.includes(NUL) || f.contents.length > PREVIEW_MAX_BYTES
    ? { path: f.path }
    : f
}

async function runInstall(svc: AgentSkillStoreService, source: string, registryId?: string) {
  const parts = source.split('/').filter(Boolean)
  let targets: Array<{ id: string; promise: Promise<skillPackage.InstallResult> }>
  if (parts.length === 3) {
    targets = [{ id: source, promise: skillPackage.install(source, registryId, svc) }]
  } else if (parts.length === 2) {
    const { results } = await registry.search('skill', source)
    const seen = new Set<string>()
    targets = []
    for (const h of results) {
      if (!h.id.startsWith(`${source}/`) || seen.has(h.id)) continue
      seen.add(h.id)
      targets.push({ id: h.id, promise: skillPackage.install(h.id, h.registryId, svc) })
    }
  } else targets = []
  if (targets.length === 0) {
    return [{ ok: false, error: `Could not resolve "${source}" to any hub skill. Pass a hub id (owner/repo/slug) or a source repo (owner/repo).` }]
  }
  return Promise.all(targets.map(async ({ id, promise }) => {
    dispatch(EVENTS.SKILL_INSTALL_PROGRESS, { id, status: 'started' })
    const result = await promise
    dispatch(EVENTS.SKILL_INSTALL_PROGRESS, result.ok ? { id, status: 'done', name: result.name } : { id, status: 'failed', error: result.error })
    return result
  }))
}

const UPDATE_CHECK_TTL_MS = 5 * 60_000
const UPDATE_CHECK_CONCURRENCY = 3
interface UpdateCacheEntry {
  at: number
  key: string
  result: skillPackage.SkillUpdateCheck
}
const updateCheckCache = new Map<string, UpdateCacheEntry>()
const updateCheckPending = new Map<string, Promise<skillPackage.SkillUpdateCheck>>()

function clearUpdateCheckCache(name?: string): void {
  if (name === undefined) {
    updateCheckCache.clear()
    updateCheckPending.clear()
  } else {
    updateCheckCache.delete(name)
    updateCheckPending.delete(name)
  }
}

/** One upstream comparison per skill per TTL; concurrent callers share the
 *  in-flight fetch. A skill without a derivable origin never touches the net. */
function checkRowUpdate(row: AgentSkillRow, force: boolean): Promise<skillPackage.SkillUpdateCheck> {
  const origin = skillOrigin(row)
  if (!origin?.id) return Promise.resolve({ updateAvailable: false })
  const key = `${origin.id}|${origin.registryId ?? ''}|${row.path ?? ''}`
  if (!force) {
    const hit = updateCheckCache.get(row.name)
    if (hit !== undefined && hit.key === key && Date.now() - hit.at < UPDATE_CHECK_TTL_MS) {
      return Promise.resolve(hit.result)
    }
    const pending = updateCheckPending.get(row.name)
    if (pending !== undefined) return pending
  }
  const task = skillPackage.checkSkillUpdate({ ...row, upstream: origin }).then((result) => {
    if (result.error) log.warn({ skill: row.name, err: result.error }, 'skill update check failed')
    else updateCheckCache.set(row.name, { at: Date.now(), key, result })
    return result
  })
  updateCheckPending.set(row.name, task)
  void task.finally(() => {
    if (updateCheckPending.get(row.name) === task) updateCheckPending.delete(row.name)
  })
  return task
}

/** Run async work over `items` with at most `limit` in flight. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

const skills: Record<string, Handler> = {
  async listSkills() {
    return { skills: (await (await skillStore()).list()).map(skillRow) }
  },
  async localSearch(input) {
    const q = str(input.q)
    if (q.length === 0 || q.length > 100) return { results: [] }
    const k = q.toLowerCase()
    const rows = await (await skillStore()).list()
    return { results: rows.filter(s => s.name.toLowerCase().includes(k) || s.description.toLowerCase().includes(k)) }
  },
  async search(input) {
    const q = str(input.q)
    if (q.length === 0 || q.length > 100) return { results: [], errors: [] }
    const { results, errors } = await registry.search('skill', q)
    return { results, errors }
  },
  async sources() { return { sources: await registry.effectiveSources('skill') } },
  async preview(input) {
    const id = str(input.id)
    if (id.length === 0) throw new Error('Invalid request')
    const registryId = typeof input.registryId === 'string' ? input.registryId : undefined
    const sources = await registry.effectiveSources('skill')
    const src = (registryId ? sources.find(s => s.id === registryId) : undefined) ?? sources.find(s => s.id === 'skills.sh') ?? sources.at(0)
    if (!src) throw new Error('No skill source available')
    let bundle: SkillBundle
    try {
      bundle = await (await registry.resolveSkillAdapter(src)).fetch(id, src)
    } catch (e) { throw new Error(errorMessage(e)) }
    if (bundle.files.length === 0) throw new Error(`No files found for "${id}"`)
    const skillMd = bundle.files.find(f => /(^|\/)skill\.md$/i.test(f.path))
    let frontmatter: Record<string, unknown> = {}
    let body = ''
    if (skillMd) {
      const parsed = parseSkillFrontmatter(skillMd.contents)
      frontmatter = parsed.data ?? {}
      body = parsed.data ? parsed.body : skillMd.contents
    }
    return {
      preview: {
        kind: 'skill', id, registryId: src.id, source: bundle.source,
        files: bundle.files.map(previewFile), frontmatter, body,
      },
    }
  },
  async installSkill(input) {
    const source = str(input.source)
    if (source.length === 0) throw new Error('Invalid request')
    const registryId = typeof input.registryId === 'string' ? input.registryId : undefined
    const results = await runInstall(await skillStore(), source, registryId)
    clearUpdateCheckCache()
    log.info({ source, registryId, count: results.length }, 'skill install attempted')
    return { results }
  },
  async uninstallSkill(input) {
    const name = str(input.name)
    const svc = await skillStore()
    await svc.remove(name)
    clearUpdateCheckCache(name)
    return { ok: true }
  },
  async skillDetail(input) {
    const row = await (await skillStore()).get(str(input.name))
    if (!row) throw new Error('Not found')
    return { skill: skillDetail(row) }
  },
  async toggleSkill(input) {
    const name = str(input.name)
    if (typeof input.enabled !== 'boolean') throw new Error('Invalid request')
    await (await skillStore()).setEnabled(name, input.enabled)
    log.info({ name, enabled: input.enabled }, 'skill toggled')
    dispatch(EVENTS.SKILL_ENABLED_CHANGED, { name, enabled: input.enabled })
    return { ok: true }
  },
  async checkUpdates(input) {
    const names = Array.isArray(input.names) ? input.names.filter((n): n is string => typeof n === 'string') : []
    const force = input.force === true
    const rows = await (await skillStore()).list()
    const wanted = names.length > 0 ? rows.filter(r => names.includes(r.name)) : rows
    const updates = await mapLimit(wanted, UPDATE_CHECK_CONCURRENCY, async row => ({
      name: row.name,
      ...(await checkRowUpdate(row, force)),
    }))
    return { updates }
  },
  async updateSkill(input) {
    const name = str(input.name)
    if (name.length === 0) throw new Error('Invalid request')
    const svc = await skillStore()
    const row = await svc.get(name)
    if (!row) throw new Error(`Skill "${name}" not found.`)
    if (!row.managed) throw new Error(`Skill "${name}" is read-only.`)
    const origin = skillOrigin(row)
    if (!origin) throw new Error(`Skill "${name}" has no recorded upstream source.`)
    const result = await skillPackage.updateSkill(name, origin, svc)
    if (!result.ok) throw new Error(result.error ?? 'Update failed')
    clearUpdateCheckCache(name)
    log.info({ name, origin }, 'skill updated')
    return { ok: true, name }
  },
}

// ── MCP ────────────────────────────────────────────────────────────

function mcpPayload(input: Record<string, unknown>, fallbackName?: string): AddBody {
  const name = str(input.name, fallbackName ?? '')
  const stringMap = (value: unknown): Record<string, string> | undefined => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    const entries = Object.entries(value)
    return entries.length ? Object.fromEntries(entries.map(([k, v]) => [k, String(v)])) : undefined
  }
  if (typeof input.command === 'string' && input.command !== '') {
    const args = Array.isArray(input.args) ? input.args.map(String) : []
    const env = stringMap(input.env)
    return { name, command: input.command, args, ...(env ? { env } : {}) }
  }
  if (typeof input.url === 'string' && input.url !== '') {
    const headers = stringMap(input.headers)
    return { name, url: input.url, ...(headers ? { headers } : {}), ...(input.auth === 'oauth' ? { auth: 'oauth' as const } : {}) }
  }
  throw new Error('Invalid request')
}

const mcp: Record<string, Handler> = {
  async listServers() { return { servers: await listAgentMcpServers() } },
  async refresh() { await restartAgentMcpServers(); return { servers: await listAgentMcpServers() } },
  async search(input) {
    const q = str(input.q).trim()
    if (q.length < 2 || q.length > 100) return { results: [], errors: [] }
    const { results, errors } = await registry.search('mcp', q)
    return { results, errors }
  },
  async sources() { return { sources: await registry.effectiveSources('mcp') } },
  async preview(input) {
    const id = str(input.id)
    if (id.length === 0) throw new Error('Invalid request')
    const registryId = typeof input.registryId === 'string' ? input.registryId : undefined
    const sources = await registry.effectiveSources('mcp')
    const catalogHit = registry.mcpCatalogDetail(id)
    const explicit = registryId ? sources.find(s => s.id === registryId) : undefined
    const isCatalog =
      registryId === 'mcp-catalog'
      || explicit?.adapter === 'catalog'
      || (!registryId && !!catalogHit)
    if (isCatalog) {
      if (!catalogHit) throw new Error('Not found')
      return { preview: { kind: 'mcp', id, registryId: registryId ?? 'mcp-catalog', ...catalogHit } }
    }
    const src = explicit
      ?? sources.find(s => s.id === 'mcp-official')
      ?? sources.find(s => s.adapter !== 'catalog')
    if (!src) throw new Error('No MCP source available')
    const detail = await registry.mcpOfficialDetail(src, id)
    return { preview: { kind: 'mcp', id, registryId: src.id, ...detail } }
  },
  async addServer(input) {
    const payload = input as unknown as AddBody
    mcpPayload(input)
    const r = await addAgentMcpServer(payload)
    log.info({ name: payload.name }, 'mcp added')
    return {
      ok: true,
      id: payload.name,
      status: r.status,
      toolCount: r.toolCount,
      ...(r.error ? { error: r.error } : {}),
      ...(r.needsAuth ? { needsAuth: true } : {}),
    }
  },
  async removeServer(input) {
    const id = str(input.id)
    await removeAgentMcpServer(id)
    log.info({ id }, 'mcp removed')
    return { ok: true }
  },
  async updateServer(input) {
    const id = str(input.id)
    const payload = input as unknown as AddBody
    mcpPayload(input, id)
    const r = await updateAgentMcpServer(id, payload)
    log.info({ name: payload.name }, 'mcp updated')
    return {
      ok: true,
      id: payload.name,
      status: r.status,
      toolCount: r.toolCount,
      ...(r.error ? { error: r.error } : {}),
      ...(r.needsAuth ? { needsAuth: true } : {}),
    }
  },
  async toggleServer(input) {
    const id = str(input.id)
    if (typeof input.enabled !== 'boolean') throw new Error('Invalid request')
    await setAgentMcpServerEnabled(id, input.enabled)
    if (input.enabled) log.info({ id }, 'mcp server enabled')
    else log.warn({ id }, 'mcp server disabled')
    dispatch(EVENTS.MCP_ENABLED_CHANGED, { id, enabled: input.enabled })
    return { ok: true }
  },
  async authorizeServer(input) {
    const id = str(input.id)
    const attempt = await startAgentMcpAuthorization(id)
    log.info({ id, phase: attempt.phase }, 'mcp auth started')
    return { ok: true, status: 'authorizing', ...attempt }
  },
}

// ── Tools ──────────────────────────────────────────────────────────

const tools: Record<string, Handler> = {
  async listTools() {
    const ctx = await agent()
    const catalog = ctx.toolCatalog
    if (!catalog) throw new Error('agent runtime has no tool catalog')
    const mcpService = ctx.mcp
    const [declared, mcpRows] = await Promise.all([
      catalog.list(),
      mcpService ? mcpService.list() : Promise.resolve([]),
    ])
    const declaredByName = new Map(declared.map(t => [t.name, t]))
    const servers = (mcpRows as Array<{ name: string }>).map(s => s.name)
    const mcpPrefixes = servers.map(name => `mcp__${name}__`)
    const live = (ctx.tools as unknown as { getAll(): Array<{ name: string; description: string }> }).getAll()
    const list: Array<AgentToolRow & { mcpServer?: string }> = []
    const listed = new Set<string>()
    for (const t of live) {
      let mcpServer: string | undefined
      if (t.name.startsWith('mcp__')) {
        for (let i = 0; i < servers.length; i++) {
          if (t.name.startsWith(mcpPrefixes[i])) {
            mcpServer = servers[i]
            break
          }
        }
      }
      const declaredRow = declaredByName.get(t.name)
      listed.add(t.name)
      if (mcpServer) list.push({ name: t.name, description: t.description, enabled: true, source: 'mcp', toggleable: false, mcpServer })
      else if (declaredRow) list.push({ ...declaredRow, description: t.description })
      else list.push({ name: t.name, description: t.description, enabled: true, source: 'agent', toggleable: false })
    }
    for (const t of declared) if (!listed.has(t.name)) list.push(t)
    return { tools: list, enabled: Object.fromEntries(list.filter(t => t.toggleable).map(t => [t.name, t.enabled])) }
  },
  async toggleTool(input) {
    const name = str(input.name)
    if (name.length === 0 || typeof input.enabled !== 'boolean') throw new Error('Invalid request')
    await (await toolCatalog()).setEnabled(name, input.enabled)
    dispatch(EVENTS.TOOL_ENABLED_CHANGED, { name, enabled: input.enabled })
    return { ok: true }
  },
}

// ── Providers ──────────────────────────────────────────────────────

function iconUrl(adapterId: string, slug: string): string {
  return `/media/providers/${encodeURIComponent(adapterId)}/${encodeURIComponent(slug)}`
}
function sameKey(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
interface PresetSnapshot {
  map: Map<string, ProviderPresetItem>
  key: unknown[]
}
let presetSnapshot: PresetSnapshot | undefined
let iconSnapshot: { key: readonly unknown[]; resolved: Map<string, string | undefined> } | undefined

async function adapterPresets(reg: RegistryAdapterRegistration): Promise<readonly ProviderPresetItem[] | undefined> {
  if (reg.presets === undefined) return undefined
  try {
    return await reg.presets()
  } catch { /* one source failing does not blank the others */
    return undefined
  }
}

/** Local provider presets keyed by the sources' returned array identities —
 *  a source rebuilds its arrays when its data changes (mtime-keyed
 *  extraction), so the same references prove the merged view is unchanged. */
async function localPresets(): Promise<PresetSnapshot> {
  const adapters = registeredRegistryAdapters().filter(([, reg]) => reg.meta.kind === 'provider')
  const loaded = await Promise.all(adapters.map(async ([id, reg]) => {
    const presets = await adapterPresets(reg)
    let icons: readonly ProviderIconItem[] | undefined
    if (reg.icons !== undefined) {
      try { icons = await reg.icons() } catch { icons = undefined }
    }
    return { id, reg, presets, icons }
  }))
  const key: unknown[] = []
  for (const item of loaded) key.push(item.id, item.reg, item.presets, item.icons)
  if (presetSnapshot !== undefined && sameKey(presetSnapshot.key, key)) return presetSnapshot
  const map = new Map<string, ProviderPresetItem>()
  for (const item of loaded) {
    if (item.presets === undefined) continue
    for (const preset of item.presets) if (!map.has(preset.id)) map.set(preset.id, preset)
  }
  presetSnapshot = { map, key }
  return presetSnapshot
}
function resolvedIcon(icon: string | undefined, snapshot: PresetSnapshot): string | undefined {
  if (!icon) return undefined
  if (/^(?:https?:\/\/|data:|blob:|\/media\/)/i.test(icon)) return icon
  if (iconSnapshot?.key !== snapshot.key) iconSnapshot = { key: snapshot.key, resolved: new Map() }
  const resolved = iconSnapshot.resolved
  if (resolved.has(icon)) return resolved.get(icon)
  let url: string | undefined
  for (const [adapterId, reg] of registeredRegistryAdapters()) {
    if (reg.meta.kind !== 'provider' || reg.icon === undefined) continue
    try {
      if (reg.icon(icon) !== null) {
        url = iconUrl(adapterId, icon)
        break
      }
    } catch { /* missing */ }
  }
  resolved.set(icon, url)
  return url
}
function decoratedPreset(adapterId: string, adapter: RegistryAdapterRegistration, preset: ProviderPresetItem): ProviderPresetItem {
  if (preset.iconUrl !== undefined || preset.icon === undefined || adapter.icon === undefined) return preset
  return { ...preset, iconUrl: iconUrl(adapterId, preset.icon) }
}
const NO_PRESETS: ProviderPresetItem[] = []
const NO_ICON_ROWS: Array<Record<string, unknown>> = []
const presetCache = new Map<string, {
  reg: RegistryAdapterRegistration
  source: readonly ProviderPresetItem[]
  out: ProviderPresetItem[]
}>()
const iconListCache = new Map<string, {
  reg: RegistryAdapterRegistration
  source: readonly ProviderIconItem[]
  out: Array<Record<string, unknown>>
}>()
let presetsResponse: { key: unknown[]; value: { presets: ProviderPresetItem[] } } | undefined
let iconsResponse: { key: unknown[]; value: { icons: Array<Record<string, unknown>> } } | undefined
let listedProviders: { version: number; presets: PresetSnapshot; providers: Array<Record<string, unknown>> } | undefined
async function writeUsageConfig(name: string, config: UsageScript | undefined): Promise<void> {
  const provider = getEffectiveProvider(name)
  const meta = { ...(provider?.meta ?? {}) }
  if (config) meta.usage_script = config
  else Reflect.deleteProperty(meta, 'usage_script')
  await setProviderMeta(name, Object.keys(meta).length > 0 ? meta : undefined)
}
/** Usage-script config a provider source seeds for a newly added provider's
 *  base URL; the first source that claims the host wins. */
function defaultUsageScript(baseUrl: string): UsageScript | undefined {
  for (const [, reg] of registeredRegistryAdapters()) {
    if (reg.meta.kind !== 'provider' || reg.usageScriptDefaults === undefined) continue
    try {
      const script = reg.usageScriptDefaults(baseUrl)
      if (script !== undefined) return script
    } catch { /* skip source */ }
  }
  return undefined
}
function providerBody(input: Record<string, unknown>): {
  raw: Record<string, unknown>
  provider: Record<string, unknown>
  meta?: { usage_script?: UsageScript }
} {
  const raw = (input.provider ?? {}) as Record<string, unknown>
  if (typeof raw.baseUrl !== 'string' || raw.baseUrl.length === 0 || typeof raw.api !== 'string' || raw.api.length === 0
    || !Array.isArray(raw.models) || raw.models.length === 0) throw new Error('Invalid provider payload')
  const { meta, ...provider } = raw
  return { raw, provider, ...(meta && typeof meta === 'object' ? { meta } : {}) }
}

/** Engine-owned provider routes answer their own usage reads; undefined lets
 *  provider sources take the query. */
async function engineUsage(
  id: string,
  provider: { baseUrl: string; apiKey: string },
  script: UsageScript | undefined,
): Promise<AgentProviderUsageResult | undefined> {
  if (!script?.enabled || !isAgentRuntimeReady()) return undefined
  const svc = (await agent()).providers
  if (svc?.queryUsage === undefined) return undefined
  return await svc.queryUsage({ id, baseUrl: provider.baseUrl, apiKey: provider.apiKey })
}

const providers: Record<string, Handler> = {
  async listProviders() {
    const snapshot = await localPresets()
    const version = providersVersion()
    if (listedProviders?.version === version && listedProviders.presets === snapshot) {
      return { providers: listedProviders.providers, defaultModel: getGlobalDefaultModel() }
    }
    const presets = snapshot.map
    const list = Object.entries(getEffectiveProviders()).map(([name, p]) => {
      const preset = presets.get(name) ?? presets.get(name.split('-')[0] ?? '')
      const icon = p.icon ?? preset?.icon
      const iconSrc = resolvedIcon(icon, snapshot)
      return {
        id: name, displayName: p.displayName ?? name, baseUrl: p.baseUrl, api: p.api, apiKey: p.apiKey,
        icon, iconColor: p.iconColor ?? preset?.iconColor, ...(iconSrc ? { iconUrl: iconSrc } : {}),
        category: p.category ?? preset?.category, apiKeyField: p.apiKeyField, providerType: p.providerType,
        websiteUrl: p.websiteUrl ?? preset?.websiteUrl, meta: p.meta, source: p.source,
        models: p.models.map(m => ({
          id: m.id,
          name: m.name,
          input: m.input,
          output: m.output,
          cost: m.cost,
          contextWindow: m.contextWindow,
          maxTokens: m.maxTokens,
          url: m.url,
          reasoningEfforts: m.reasoningEfforts,
        })),
      }
    })
    listedProviders = { version, presets: snapshot, providers: list }
    return { providers: list, defaultModel: getGlobalDefaultModel() }
  },
  async providerCatalog(input) {
    const q = str(input.q)
    const sourceId = str(input.source)
    const offset = Math.max(0, pageInt(input.offset, 0))
    const limit = Math.max(1, Math.min(200, pageInt(input.limit, 60)))
    const sources = await effectiveSources('provider')
    const all: Array<Record<string, unknown>> = []
    await Promise.all(sources.map(async (src) => {
      const adapterId = src.adapter ?? ''
      const reg = adapterId === '' ? undefined : getRegistryAdapter(adapterId)
      try {
        if (reg?.catalog !== undefined) {
          for (const row of await reg.catalog(src, q)) {
            const icon = row.iconUrl === undefined && row.icon !== undefined && reg.icon !== undefined
              ? iconUrl(adapterId, row.icon)
              : undefined
            all.push({ ...row, source: src.id, ...(icon === undefined ? {} : { iconUrl: icon }) })
          }
        } else if (adapterId === 'openai' || adapterId === 'anthropic') {
          const catalog = await fetchCatalogCached(src.baseUrl, adapterId === 'openai' ? 'openai' : 'anthropic')
          for (const e of searchCatalog(catalog, q)) all.push({ ...e, source: src.id })
        }
      } catch { /* per-source failures are non-fatal */ }
    }))
    const filtered = sourceId ? all.filter(r => r.source === sourceId) : all
    return { results: filtered.slice(offset, offset + limit), total: filtered.length }
  },
  async catalogDetail(input) {
    const providerId = str(input.provider)
    if (providerId.length === 0) throw new Error('Missing ?provider= query param')
    const modelId = typeof input.model === 'string' && input.model !== '' ? input.model : undefined
    const sourceId = typeof input.source === 'string' && input.source !== '' ? input.source : undefined
    const sources = await effectiveSources('provider')
    const src = (sourceId ? sources.find(s => s.id === sourceId) : undefined) ?? sources.at(0)
    if (!src) throw new Error('No provider source available')
    const adapterId = src.adapter ?? ''
    const reg = adapterId === '' ? undefined : getRegistryAdapter(adapterId)
    const detail: ProviderDetailRow | import('@lucky/providers').ProviderDetail | null =
      reg?.detail !== undefined ? await reg.detail(src, providerId, modelId) : await catalogDetail(src, providerId, modelId)
    if (!detail) throw new Error('Not found')
    const decorated = detail.iconUrl === undefined && detail.icon !== undefined && reg?.icon !== undefined
      ? { ...detail, iconUrl: iconUrl(adapterId, detail.icon) } : detail
    return { preview: { kind: 'provider', providerId, ...decorated } }
  },
  async providerSources() { return { sources: await effectiveSources('provider') } },
  async searchProviders(input) {
    const q = str(input.q)
    if (q.trim().length < 2) return { results: [] }
    const { search } = await import('@lucky/registry')
    const { results, errors } = await search('provider', q)
    return { results, error: errors.length ? errors.map(e => e.message).join('; ') : undefined }
  },
  async providerPresets() {
    const loaded = await Promise.all(registeredRegistryAdapters().map(async ([id, reg]) => {
      if (reg.meta.kind !== 'provider') return { id, reg, mode: 'skip', out: NO_PRESETS }
      if (reg.presets === undefined) return { id, reg, mode: 'none', out: NO_PRESETS }
      try {
        const source = await reg.presets()
        const hit = presetCache.get(id)
        if (hit !== undefined && hit.reg === reg && hit.source === source) return { id, reg, mode: 'out', out: hit.out }
        const out = source.map(preset => decoratedPreset(id, reg, preset))
        presetCache.set(id, { reg, source, out })
        return { id, reg, mode: 'out', out }
      } catch { /* skip source */
        return { id, reg, mode: 'error', out: NO_PRESETS }
      }
    }))
    const key: unknown[] = []
    for (const item of loaded) key.push(item.id, item.reg, item.mode, item.out)
    if (presetsResponse !== undefined && sameKey(presetsResponse.key, key)) return presetsResponse.value
    const value = { presets: loaded.flatMap(item => item.out) }
    presetsResponse = { key, value }
    return value
  },
  async providerIcons() {
    const loaded = await Promise.all(registeredRegistryAdapters().map(async ([adapterId, reg]) => {
      if (reg.meta.kind !== 'provider') return { id: adapterId, reg, mode: 'skip', out: NO_ICON_ROWS }
      if (reg.icons === undefined) return { id: adapterId, reg, mode: 'none', out: NO_ICON_ROWS }
      try {
        const source = await reg.icons()
        const hit = iconListCache.get(adapterId)
        if (hit !== undefined && hit.reg === reg && hit.source === source) return { id: adapterId, reg, mode: 'out', out: hit.out }
        const out = source.map(icon => ({ ...icon, iconUrl: iconUrl(adapterId, icon.id) }))
        iconListCache.set(adapterId, { reg, source, out })
        return { id: adapterId, reg, mode: 'out', out }
      } catch { /* skip source */
        return { id: adapterId, reg, mode: 'error', out: NO_ICON_ROWS }
      }
    }))
    const key: unknown[] = []
    for (const item of loaded) key.push(item.id, item.reg, item.mode, item.out)
    if (iconsResponse !== undefined && sameKey(iconsResponse.key, key)) return iconsResponse.value
    const value = { icons: loaded.flatMap(item => item.out) }
    iconsResponse = { key, value }
    return value
  },
  providerUsageConfig() {
    for (const [, reg] of registeredRegistryAdapters()) {
      if (reg.meta.kind !== 'provider' || reg.usageConfig === undefined) continue
      try {
        const config = reg.usageConfig()
        if (config !== undefined) return config
      } catch { /* skip source */ }
    }
    return null
  },
  providerFormConfig() {
    for (const [, reg] of registeredRegistryAdapters()) {
      if (reg.meta.kind !== 'provider' || reg.form === undefined) continue
      try {
        const config = reg.form()
        if (config !== undefined) return config
      } catch { /* skip source */ }
    }
    return null
  },
  async discoverProviderModels(input) {
    const request: AgentProviderDiscoveryRequest = {}
    for (const k of ['provider', 'baseURL', 'api', 'apiKey'] as const) {
      const value = input[k]
      if (typeof value === 'string' && value !== '') request[k] = value
    }
    if (request.provider === undefined && request.baseURL === undefined) throw new Error('provider or baseURL required')
    return { models: await discoverProviderModels(request) }
  },
  async addProvider(input) {
    const name = str(input.name)
    if (name.length === 0) throw new Error('Missing ?name= query param')
    const { provider, meta } = providerBody(input)
    const usage = meta?.usage_script ?? defaultUsageScript(provider.baseUrl as string)
    const p = await addProvider(name, provider)
    if (usage) await writeUsageConfig(name, usage)
    dispatch(EVENTS.CONFIG_CHANGED)
    return { ok: true, provider: p }
  },
  async updateProvider(input) {
    const name = str(input.name)
    const { provider, meta } = providerBody(input)
    const p = await updateProvider(name, provider)
    if (meta?.usage_script) await writeUsageConfig(name, meta.usage_script)
    dispatch(EVENTS.CONFIG_CHANGED)
    return { ok: true, provider: p }
  },
  async removeProvider(input) {
    await deleteProvider(str(input.name))
    dispatch(EVENTS.CONFIG_CHANGED)
    return { ok: true }
  },
  async providerUsage(input) {
    const name = str(input.name)
    const provider = getEffectiveProvider(name)
    if (!provider) throw new Error(`Provider "${name}" not found`)
    const script = provider.meta?.usage_script
    const owned = await engineUsage(name, provider, script)
    if (owned !== undefined) return owned
    return await queryProviderUsage(provider, script)
  },
  async testProviderUsage(input) {
    const name = str(input.name)
    const provider = getEffectiveProvider(name)
    if (!provider) throw new Error(`Provider "${name}" not found`)
    const { UsageScriptSchema } = await import('@lucky/settings')
    const parsed = UsageScriptSchema.safeParse(input.script)
    if (!parsed.success) throw new Error('Invalid usage script')
    const owned = await engineUsage(name, provider, parsed.data)
    if (owned !== undefined) return owned
    return await queryProviderUsage(provider, parsed.data)
  },
  async saveProviderUsage(input) {
    const name = str(input.name)
    if (!getEffectiveProvider(name)) throw new Error(`Provider "${name}" not found`)
    const { UsageScriptSchema } = await import('@lucky/settings')
    const parsed = UsageScriptSchema.safeParse(input.script)
    if (!parsed.success) throw new Error('Invalid usage script')
    await writeUsageConfig(name, parsed.data)
    return { ok: true }
  },
  async setDefaultProvider(input) {
    const name = str(input.name)
    const modelId = str(input.modelId)
    if (modelId.length === 0) throw new Error('Invalid body')
    if (getEffectiveProvider(name) === undefined) throw new Error(`Provider "${name}" not found`)
    const primary = await setGlobalDefaultModel(`${name}/${modelId}`)
    dispatch(EVENTS.CONFIG_CHANGED)
    return { ok: true, primary }
  },
}

const config: Record<string, Handler> = {
  async cwd() {
    let workspaces: Array<{ id: string; path: string; title: string }> | null = null
    if (isAgentRuntimeReady()) {
      try {
        const registry = (await agent()).workspaceRegistry
        workspaces = registry.list().map(w => ({
          id: w.id,
          path: registry.environments.mainDirectory(w.defaultEnvironmentId),
          title: w.title,
        }))
      } catch { workspaces = null }
    }
    return { cwd: getDefaultCwd() ?? '', workspaces }
  },
  async setCwd(input) {
    const cwd = str(input.cwd).trim()
    const resolved = cwd ? await resolveSessionCwd(cwd) : ''
    if (resolved === undefined) throw new Error(`not a directory: ${cwd}`)
    const cfg = loadConfig()
    writeConfig({ ...cfg, defaults: { ...cfg.defaults, cwd: resolved } })
    reloadConfig()
    return { ok: true, cwd: resolved }
  },
  export() { return loadConfig() },
}

const registryMethods: Record<string, Handler> = {
  async catalog() { return { sources: await listManageableSources(), adapters: registryAdapterCatalog() } },
  async setSources(input) {
    const sources = Array.isArray(input.sources) ? input.sources : []
    await setManageableSources(sources as never)
    return { sources: await listManageableSources() }
  },
}

export const handlers: Record<string, Handler> = {
  ...Object.fromEntries(Object.entries(config).map(([k, v]) => [`config.${k}`, v])),
  ...Object.fromEntries(Object.entries(registryMethods).map(([k, v]) => [`registry.${k}`, v])),
  ...Object.fromEntries(Object.entries(skills).map(([k, v]) => [`skillStore.${k}`, v])),
  ...Object.fromEntries(Object.entries(mcp).map(([k, v]) => [`mcp.${k}`, v])),
  ...Object.fromEntries(Object.entries(tools).map(([k, v]) => [`toolCatalog.${k}`, v])),
  ...Object.fromEntries(Object.entries(providers).map(([k, v]) => [`providers.${k}`, v])),
  ...Object.fromEntries(Object.entries(usageMethods).map(([k, v]) => [`usage.${k}`, v as Handler])),
}
