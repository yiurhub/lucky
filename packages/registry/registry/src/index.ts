import { errorMessage } from '@lucky/util-core/errors.js'
/** Pluggable install sources for Skills + MCP + provider catalog search. Each
 *  source is a fetch-based adapter behind a uniform `search()` contract so the
 *  setting window can search/install across multiple registries, toggle
 *  built-ins on/off, and add custom ones. Provider sources and their adapters
 *  are registered by plugins (e.g. the builtin cc-switch plugin) through
 *  `registerRegistrySource` / `registerRegistryAdapter`; the core ships only
 *  the seam. User overrides live in `~/.lucky/registries.json`; built-in
 *  defaults are defined in code and never persisted. */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'
import type { McpServerSpec, UsageScript } from '@lucky/settings'
import type { SkillAdapter, SkillSourceAdapter } from '@lucky/skill/sources/types.js'
import type { ProviderFormConfig, ProviderPresetItem } from '@lucky/providers/presets.js'
import type { ProviderUsageConfig, UsageProvider, UsageResult } from '@lucky/providers/usage-types.js'
import logger from '@lucky/util-core/logger.js'

export type {
  ProviderFormConfig,
  ProviderFormOption,
  ProviderPresetItem,
} from '@lucky/providers/presets.js'
export type {
  ProviderUsageConfig,
  UsageData,
  UsageDetector,
  UsageProvider,
  UsageResult,
  UsageScript,
  UsageTemplate,
} from '@lucky/providers/usage-types.js'

const log = logger('registry')
const REGISTRIES_FILE = join(getLuckyDir(), 'registries.json')
const TIMEOUT_MS = 30_000

export type RegistryKind = 'skill' | 'mcp' | 'provider'

export type McpAdapter = 'official' | 'catalog'
export type AnyAdapter = SkillAdapter | McpAdapter | 'openai' | 'anthropic'

export interface RegistrySource {
  id: string
  kind: RegistryKind
  name: string
  baseUrl: string
  /** true = code-defined default; false = user-added via registries.json */
  builtin: boolean
  /** Selects which adapter parses search results / install fetches. The
   *  adapter is registered by a plugin (or one of the code-defined rows in
   *  {@link ADAPTER_CATALOG}).
   *  Skill: see {@link SkillAdapter} (default 'skillsh').
   *  MCP:   see {@link McpAdapter} (default 'official'). */
  adapter?: AnyAdapter | (string & {})
}

export interface RegistryHit {
  /** Install id: skill hub id (`owner/repo/slug`) or MCP registry name. */
  id: string
  /** Stable dedupe key across sources — e.g. `anthropics/skills/pdf`,
   *  `clawhub/<slug>`, `well-known:<host>/<name>`. Duplicates with lower
   *  trust are dropped in {@link unifiedMerge}. */
  identifier: string
  /** Which source produced this hit (so install knows where to resolve). */
  registryId: string
  name: string
  description?: string
  /** Namespace / owner-repo, for display. */
  source: string
  installs?: number
  /** Trust tier — drives dedupe priority (builtin > trusted > community). */
  trust: 'builtin' | 'trusted' | 'community'
  /** MCP only: resolved connection spec, written verbatim on install. */
  spec?: McpServerSpec
  /** MCP only: transport label for the card badge. */
  transport?: string
}

// Trust rank — identical at all three use sites in hermes (skills_guard.py:44).
export const TRUST_RANK: Record<string, number> = { builtin: 2, trusted: 1, community: 0 }


// Built-in sources — baseUrl values are adapter defaults, overridable by a
// custom source of the same id. Skill + MCP sources mirror hermes's
// `create_source_router` set (skills_hub.py:4055), default-enabled.
export const BUILTIN_SOURCES: readonly RegistrySource[] = [
  // ── Skill sources ──────────────────────────────────────────────────
  {
    id: 'github',
    kind: 'skill',
    name: 'GitHub skill taps (Anthropic/OpenAI/HF/NVIDIA)',
    baseUrl: 'https://api.github.com',
    builtin: true,
    adapter: 'github',
  },
  {
    id: 'skills.sh',
    kind: 'skill',
    name: 'skills.sh',
    baseUrl: 'https://skills.sh',
    builtin: true,
    adapter: 'skillsh',
  },
  {
    id: 'claude-marketplace',
    kind: 'skill',
    name: 'Claude marketplace',
    baseUrl: 'https://api.github.com',
    builtin: true,
    adapter: 'claude-marketplace',
  },
  {
    id: 'clawhub',
    kind: 'skill',
    name: 'ClawHub',
    baseUrl: 'https://clawhub.ai/api/v1',
    builtin: true,
    adapter: 'clawhub',
  },
  {
    id: 'lobehub',
    kind: 'skill',
    name: 'LobeHub agents',
    baseUrl: 'https://chat-agents.lobehub.com',
    builtin: true,
    adapter: 'lobehub',
  },
  { id: 'well-known', kind: 'skill', name: '.well-known/skills', baseUrl: '', builtin: true, adapter: 'well-known' },
  { id: 'url', kind: 'skill', name: 'Direct SKILL.md URL', baseUrl: '', builtin: true, adapter: 'url' },
  // ── MCP sources ────────────────────────────────────────────────────
  {
    id: 'mcp-official',
    kind: 'mcp',
    name: 'MCP Registry · official',
    baseUrl: 'https://registry.modelcontextprotocol.io',
    builtin: true,
    adapter: 'official',
  },
  { id: 'mcp-catalog', kind: 'mcp', name: 'Built-in MCP catalog', baseUrl: '', builtin: true, adapter: 'catalog' },
]

/** One row of the adapter catalog served to the manage-sources UI (mirrors
 *  the desktop's shared AdapterMeta contract). Adding an adapter = a row
 *  here + the adapter module + the SKILL_ADAPTERS map entry. */
export interface AdapterMeta {
  id: string
  kind: RegistryKind
  label: string
  sub: string
  baseUrlRequired: boolean
  baseUrlPlaceholder?: string
  searchable: boolean
}

/** Static adapter directory — the source of truth the settings UI renders
 *  its adapter picker from, so the frontend list can't drift from what the
 *  adapters actually support. */
/** One provider/model row of a provider source's searchable catalog. */
export interface ProviderCatalogRow {
  providerId: string
  providerName: string
  model: { id: string; name: string; input: string[]; toolCall?: boolean }
  baseUrl: string
  api: string
  icon?: string
  iconUrl?: string
  iconColor?: string
  category?: string
  websiteUrl?: string
}

/** One provider source's deep preview row (the hub detail view). */
export interface ProviderDetailRow {
  providerName: string
  baseUrl?: string
  api?: string
  docsUrl?: string
  websiteUrl?: string
  icon?: string
  iconUrl?: string
  iconColor?: string
  model?: {
    id: string
    name: string
    contextWindow?: number
    maxTokens?: number
    input?: string[]
    output?: string[]
    toolCall?: boolean
    cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number }
  }
  siblingModels: Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number }>
}

/** One icon icon the adapter's local source advertises (cc-switch extract). */
export interface ProviderIconItem {
  id: string
  name: string
  keywords?: readonly string[]
  defaultColor?: string
  category?: string
}

export interface RegistryAdapterRegistration {
  meta: AdapterMeta
  /** Generic search for any kind; skill adapters may also supply the install
   *  resolver through `skill`. */
  search?: (src: RegistrySource, query: string) => Promise<RegistryHit[]>
  skill?: SkillSourceAdapter
  /** Provider quick-fill preset rows (the add-dialog template list). */
  presets?: () => Promise<readonly ProviderPresetItem[]> | readonly ProviderPresetItem[]
  /** Client-facing add-provider form vocabulary and display labels. */
  form?: () => ProviderFormConfig | undefined
  /** Provider icon bytes for one preset slug. */
  icon?: (slug: string) => { bytes: Uint8Array; contentType: string } | null
  /** Icons the adapter's local source offers to the picker. */
  icons?: () => Promise<readonly ProviderIconItem[]> | readonly ProviderIconItem[]
  /** Provider model catalog rows for one source. */
  catalog?: (src: RegistrySource, query: string) => Promise<readonly ProviderCatalogRow[]>
  /** One provider's deep preview row for one source. */
  detail?: (src: RegistrySource, providerId: string, modelId?: string) => Promise<ProviderDetailRow | null>
  /** Answer one provider's usage query for the templates this source
   *  implements; undefined defers to the next adapter or the generic script
   *  executor. */
  usageQuery?: (
    provider: UsageProvider,
    script: UsageScript,
    signal?: AbortSignal,
  ) => Promise<UsageResult | undefined> | UsageResult | undefined
  /** Usage-script config to seed on a freshly added provider for its base URL. */
  usageScriptDefaults?: (baseUrl: string) => UsageScript | undefined
  /** Client-facing usage-query configuration and display vocabulary. */
  usageConfig?: () => ProviderUsageConfig | undefined
}

/** Plugin registrations live on a Symbol.for global: the backend keeps its
 *  statically imported copy of this module while a `pnpm build` HMR reload
 *  evaluates a fresh copy for the reloaded plugins (plugin-host/cc-switch).
 *  Sharing one store keeps those registrations visible to the API layer. */
const REGISTRY_GLOBAL = Symbol.for('lucky.registryPlugins')
const pluginRegistrations = ((globalThis as Record<symbol, {
  adapters?: Map<string, RegistryAdapterRegistration>
  sources?: Map<string, RegistrySource>
} | undefined>)[REGISTRY_GLOBAL] ??= {})
const registeredAdapters = (pluginRegistrations.adapters ??= new Map<string, RegistryAdapterRegistration>())
const registeredSources = (pluginRegistrations.sources ??= new Map<string, RegistrySource>())

/** Register a plugin-provided install adapter. The catalog the sources UI
 *  reads is the code-defined set plus these rows, so a plugin can add a new
 *  adapter without an entry in this file. Returns an unregister function. */
export function registerRegistryAdapter(reg: RegistryAdapterRegistration): () => void {
  if (ADAPTER_CATALOG.some(row => row.id === reg.meta.id)) {
    throw new Error(`registry adapter "${reg.meta.id}" is built in`)
  }
  registeredAdapters.set(reg.meta.id, reg)
  return () => { registeredAdapters.delete(reg.meta.id) }
}

/** Register a plugin-provided source (enabled by default, togglable in the
 *  sources UI like a built-in). Returns an unregister function. */
export function registerRegistrySource(source: RegistrySource): () => void {
  registeredSources.set(source.id, { ...source, builtin: true })
  return () => { registeredSources.delete(source.id) }
}

export function registryAdapterCatalog(): readonly AdapterMeta[] {
  return [...ADAPTER_CATALOG, ...[...registeredAdapters.values()].map(reg => reg.meta)]
}

/** One plugin-registered adapter by id (undefined for the code-defined rows). */
export function getRegistryAdapter(id: string): RegistryAdapterRegistration | undefined {
  return registeredAdapters.get(id)
}

/** Every plugin-registered adapter, for a route that aggregates their hooks. */
export function registeredRegistryAdapters(): Array<[string, RegistryAdapterRegistration]> {
  return [...registeredAdapters.entries()]
}

export const ADAPTER_CATALOG: readonly AdapterMeta[] = [
  // ── Skill adapters ─────────────────────────────────────────────────
  {
    id: 'skillsh',
    kind: 'skill',
    label: 'skills.sh',
    sub: 'skills.sh 兼容 hub',
    baseUrlRequired: true,
    baseUrlPlaceholder: 'https://skills.sh',
    searchable: true,
  },
  {
    id: 'github',
    kind: 'skill',
    label: 'GitHub',
    sub: 'GitHub Contents API（Anthropic/OpenAI/HF/NVIDIA taps）',
    baseUrlRequired: true,
    baseUrlPlaceholder: 'https://api.github.com',
    searchable: true,
  },
  {
    id: 'claude-marketplace',
    kind: 'skill',
    label: 'Claude marketplace',
    sub: 'GitHub marketplace taps',
    baseUrlRequired: true,
    baseUrlPlaceholder: 'https://api.github.com',
    searchable: true,
  },
  {
    id: 'clawhub',
    kind: 'skill',
    label: 'ClawHub',
    sub: 'clawhub.ai API',
    baseUrlRequired: true,
    baseUrlPlaceholder: 'https://clawhub.ai/api/v1',
    searchable: true,
  },
  {
    id: 'lobehub',
    kind: 'skill',
    label: 'LobeHub',
    sub: 'LobeHub agent marketplace',
    baseUrlRequired: true,
    baseUrlPlaceholder: 'https://chat-agents.lobehub.com',
    searchable: true,
  },
  {
    id: 'well-known',
    kind: 'skill',
    label: '.well-known',
    sub: '/.well-known/skills/index.json',
    baseUrlRequired: true,
    baseUrlPlaceholder: 'https://example.com',
    searchable: true,
  },
  {
    id: 'url',
    kind: 'skill',
    label: 'Direct URL',
    sub: '直接 SKILL.md URL',
    baseUrlRequired: false,
    searchable: false,
  },
  // ── MCP adapters ───────────────────────────────────────────────────
  {
    id: 'official',
    kind: 'mcp',
    label: 'Official Registry',
    sub: 'registry.modelcontextprotocol.io',
    baseUrlRequired: true,
    baseUrlPlaceholder: 'https://registry.modelcontextprotocol.io',
    searchable: true,
  },
  {
    id: 'catalog',
    kind: 'mcp',
    label: 'Built-in Catalog',
    sub: '内置精选 MCP 目录',
    baseUrlRequired: false,
    searchable: false,
  },
  // ── Provider adapters ──────────────────────────────────────────────
  {
    id: 'openai',
    kind: 'provider',
    label: 'OpenAI /v1/models',
    sub: 'OpenAI-compatible 列表',
    baseUrlRequired: true,
    baseUrlPlaceholder: 'https://api.openai.com/v1',
    searchable: false,
  },
  {
    id: 'anthropic',
    kind: 'provider',
    label: 'Anthropic /v1/models',
    sub: 'Anthropic-style 列表',
    baseUrlRequired: true,
    baseUrlPlaceholder: 'https://api.anthropic.com/v1',
    searchable: false,
  },
]

/** Built-in MCP catalog entries — curated servers shipped with lucky.
 *  These are individual servers (not searchable sources); returned directly
 *  by the "catalog" MCP adapter in {@link search}. Each carries its
 *  pre-resolved connection spec. */
export const BUILTIN_MCP_ENTRIES: readonly RegistryHit[] = [
  {
    id: 'linear',
    identifier: 'catalog/linear',
    registryId: 'mcp-catalog',
    name: 'linear',
    description: 'Find, create, and update Linear issues, projects, and comments.',
    source: 'https://linear.app/docs/mcp',
    trust: 'builtin',
    spec: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' },
    transport: 'http',
  },
  {
    id: 'n8n',
    identifier: 'catalog/n8n',
    registryId: 'mcp-catalog',
    name: 'n8n',
    description: 'Manage and inspect n8n workflows (stdio bridge, no public port).',
    source: 'https://github.com/CyberSamuraiX/hermes-n8n-mcp',
    trust: 'builtin',
    spec: { command: 'npx', args: ['-y', 'hermes-n8n-mcp'] },
    transport: 'stdio',
  },
  {
    id: 'unreal-engine',
    identifier: 'catalog/unreal-engine',
    registryId: 'mcp-catalog',
    name: 'unreal-engine',
    description: 'Drive the Unreal Engine 5.8 editor over its local MCP server.',
    source: 'https://dev.epicgames.com/documentation/unreal-engine/unreal-mcp-in-unreal-editor',
    trust: 'builtin',
    spec: { url: 'http://127.0.0.1:8000/mcp' },
    transport: 'http',
  },
]

/** Preview face of one MCP server (official-registry entry or catalog row) —
 *  the route wraps it with kind/id/registryId into the desktop contract. */
export interface McpServerDetail {
  name: string
  /** Absolute http(s) image URL when the source carries one. */
  icon?: string
  title?: string
  description?: string
  version?: string
  readme?: string
  repositoryUrl?: string
  remotes?: Array<{ type?: string; url: string }>
  packages?: Array<{ registryType?: string; identifier?: string; runtimeHint?: string }>
  installCommand?: string
  spec?: McpServerSpec
  transport?: string
  auth?: string
}

/** Built-in catalog row → preview detail. No network; `source` (a docs /
 *  repo link) rides as repositoryUrl, the spec's auth flag is lifted. */
export function mcpCatalogDetail(id: string): McpServerDetail | undefined {
  const hit = BUILTIN_MCP_ENTRIES.find(e => e.id === id)
  if (!hit) return undefined
  const auth = hit.spec && 'auth' in hit.spec ? hit.spec.auth : undefined
  const installCommand = hit.spec
    ? ('command' in hit.spec ? [hit.spec.command, ...(hit.spec.args ?? [])].join(' ') : hit.spec.url)
    : undefined
  return {
    name: hit.name,
    ...(hit.description ? { description: hit.description } : {}),
    ...(hit.source ? { repositoryUrl: hit.source } : {}),
    ...(hit.spec ? { spec: hit.spec } : {}),
    ...(hit.transport ? { transport: hit.transport } : {}),
    ...(auth ? { auth } : {}),
    ...(installCommand ? { installCommand } : {}),
  }
}

interface RegistriesDisk {
  /** Built-in ids the user has turned off. */
  disabled?: string[]
  /** User-added sources. `builtin` is never persisted — custom entries are
   *  by definition not built-ins, so it's forced to false on read. An absent
   *  `enabled` means on; `false` is a custom source the user turned off. */
  custom?: Array<Omit<RegistrySource, 'builtin'> & { enabled?: boolean }>
}

let diskCache: { mtimeMs: number; data: RegistriesDisk } | undefined

async function loadDisk(): Promise<RegistriesDisk> {
  try {
    const mtimeMs = (await stat(REGISTRIES_FILE)).mtimeMs
    if (diskCache?.mtimeMs === mtimeMs) return diskCache.data
    const data = JSON.parse(await readFile(REGISTRIES_FILE, 'utf-8')) as RegistriesDisk
    diskCache = { mtimeMs, data }
    return data
  } catch {
    diskCache = undefined
    return {}
  }
}

async function saveDisk(d: RegistriesDisk): Promise<void> {
  await mkdir(getLuckyDir(), { recursive: true })
  await writeFile(REGISTRIES_FILE, JSON.stringify(d, null, 2))
  diskCache = undefined
}

/** Effective sources for a kind = enabled built-ins + enabled custom sources of that kind. */
export async function effectiveSources(kind: RegistryKind): Promise<RegistrySource[]> {
  const d = await loadDisk()
  const disabled = new Set(d.disabled ?? [])
  const builtins = [...BUILTIN_SOURCES, ...registeredSources.values()]
    .filter(s => s.kind === kind && !disabled.has(s.id))
  const customs = (d.custom ?? [])
    .filter(s => s.kind === kind && s.id && s.baseUrl && s.enabled !== false)
    .map((s): RegistrySource => ({
      id: s.id,
      kind: s.kind,
      name: s.name,
      baseUrl: s.baseUrl,
      builtin: false,
      ...(s.adapter ? { adapter: s.adapter } : {}),
    }))
  return [...builtins, ...customs]
}

/** Every source (both kinds) with its current enabled flag — for the manage UI. */
export async function listManageableSources(): Promise<Array<RegistrySource & { enabled: boolean }>> {
  const d = await loadDisk()
  const disabled = new Set(d.disabled ?? [])
  const builtins = [...BUILTIN_SOURCES, ...registeredSources.values()].map(s => ({ ...s, enabled: !disabled.has(s.id) }))
  const customs = (d.custom ?? [])
    .filter(s => s.id && s.baseUrl)
    .map((s): RegistrySource & { enabled: boolean } => ({
      id: s.id,
      kind: s.kind,
      name: s.name,
      baseUrl: s.baseUrl,
      builtin: false,
      ...(s.adapter ? { adapter: s.adapter } : {}),
      enabled: s.enabled !== false,
    }))
  return [...builtins, ...customs]
}

/** Replace the user overrides. Built-ins are reconciled from `sources`'s
 *  enabled flags + custom entries; built-in definitions are never persisted. */
export async function setManageableSources(sources: Array<RegistrySource & { enabled: boolean }>): Promise<void> {
  const disabled = sources.filter(s => s.builtin && !s.enabled).map(s => s.id)
  const custom = sources
    .filter(s => !s.builtin)
    .map((s) => {
      const { id, kind, name, baseUrl, adapter, enabled } = s
      return {
        id,
        kind,
        name,
        baseUrl,
        ...(adapter ? { adapter } : {}),
        ...(enabled ? {} : { enabled: false }),
      }
    })
  await saveDisk({ disabled, custom })
}

/** Resolve a hub's baseUrl by source id (default skills.sh for skills). */
export async function sourceBaseUrl(registryId?: string): Promise<string> {
  const d = await loadDisk()
  const all = [...BUILTIN_SOURCES, ...registeredSources.values(), ...(d.custom ?? [])]
  const found = registryId ? all.find(s => s.id === registryId) : undefined
  return found?.baseUrl ?? BUILTIN_SOURCES[0].baseUrl
}

// HTTP helper with timeout — aborts the request when TIMEOUT_MS elapses, or
// when the caller's own deadline signal aborts first.
async function httpGet<T>(url: string, signal?: AbortSignal): Promise<T> {
  const c = new AbortController()
  const onAbort = (): void => { c.abort() }
  if (signal) {
    if (signal.aborted) c.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const t = setTimeout(() => { c.abort() }, TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: c.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(t)
    signal?.removeEventListener('abort', onAbort)
  }
}

// MCP adapter — official-registry-compatible: GET {base}/v0/servers.
// No server-side keyword search exists, so we page-bounded-fetch and dedupe.
interface OfficialRemote {
  type?: string
  url: string
}
interface OfficialPkgArg {
  value?: string
  type?: string
}
interface OfficialPackage {
  /** Package host — "npm" | "pypi" | "oci" | … selects the default runner. */
  registryType?: string
  /** Package name on that host (what npx/uvx invokes). */
  identifier?: string
  /** Explicit runner hint ("npx", "uvx", …) when the registry names one. */
  runtimeHint?: string
  /** Runner flags preceding the package name (e.g. npx's `-y`). */
  runtimeArguments?: OfficialPkgArg[]
  transport?: { type?: string; command?: string; args?: string[] }
}
interface OfficialServer {
  server: {
    name: string
    title?: string
    description?: string
    version?: string
    readme?: string
    /** Brand marks — the registry ships these as an array, not a scalar. */
    icons?: Array<{ src?: string; mimeType?: string }>
    repository?: { url?: string }
    remotes?: OfficialRemote[]
    packages?: OfficialPackage[]
  }
  _meta?: Record<string, { isLatest?: boolean; status?: string }>
}
interface OfficialResp {
  servers?: OfficialServer[]
  metadata?: { nextCursor?: string }
}

// Page size + cap for a single search. The registry exposes a server-side
// `search` (substring on name, minimum 3 chars) and `version=latest` (without
// it pages mix every version of every server); the cursor may still spill to
// multiple pages — bounded so a broad query can't crawl forever.
const MCP_PAGE_LIMIT = 100
const MCP_MAX_PAGES = 3

function searchTokens(q: string): string[] {
  return q.trim().toLowerCase().split(/\s+/).filter(Boolean)
}

function normalizedSearchText(s: string): string {
  return s.toLowerCase().replace(/[\s/_-]+/g, ' ').trim()
}

function nameScore(raw: string, queryLower: string, queryNorm: string): number {
  const lower = raw.toLowerCase()
  const tail = lower.split('/').pop() ?? lower
  const norm = normalizedSearchText(lower)
  const tailNorm = normalizedSearchText(tail)
  if (lower === queryLower || norm === queryNorm || tail === queryLower || tailNorm === queryNorm) return 100
  if (norm.startsWith(queryNorm) || tailNorm.startsWith(queryNorm)) return 80
  if (norm.split(' ').includes(queryNorm) || tailNorm.split(' ').includes(queryNorm)) return 70
  if (norm.includes(queryNorm) || tailNorm.includes(queryNorm)) return 60
  return 0
}

/** Relevance score for one registry hit: null when any query token is absent
 *  from name/id or from the description. Exact matches outrank prefixes, name
 *  matches beat description-only hits. Short (< 3 chars) tokens only match a
 *  description word prefix, so "li" cannot hit "public". */
function mcpMatchScore(
  hit: Pick<RegistryHit, 'name' | 'id' | 'description'>,
  query: string,
  tokens: string[],
): number | null {
  const names = [hit.name, hit.id].filter(Boolean)
  const nameTexts = names.flatMap(n => [n.toLowerCase(), normalizedSearchText(n)])
  const desc = (hit.description ?? '').toLowerCase()
  const descWords = desc.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const matches = (token: string): boolean =>
    nameTexts.some(text => text.includes(token))
    || (token.length < 3 ? descWords.some(word => word.startsWith(token)) : desc.includes(token))
  if (!tokens.every(matches)) return null
  const queryLower = query.trim().toLowerCase()
  const queryNorm = normalizedSearchText(query)
  let best = 0
  for (const raw of names) best = Math.max(best, nameScore(raw, queryLower, queryNorm))
  if (best > 0) return best
  if (tokens.every(t => nameTexts.some(text => text.includes(t)))) return 45
  return 20
}

// registryType → default runner. The registry's stdio packages carry the
// package name + host but NOT a pre-resolved command, so the command is
// derived from the host's standard runner. Hosts without a known runner
// return null and the UI hides their install button.
const PACKAGE_RUNNERS: Record<string, string> = { npm: 'npx', pypi: 'uvx' }

/** Map one registry server entry to a connection spec + transport label.
 *  Prefers a remote (http/sse) endpoint; falls back to the first stdio
 *  package whose runner we can resolve (transport.command → runtimeHint →
 *  host's default runner). Servers with neither return null — the UI hides
 *  the install button rather than writing a name-only entry. */
function specFromOfficial(s: OfficialServer['server']): { spec: McpServerSpec; transport: string } | null {
  // The dsh mcp-client speaks Streamable HTTP only — an SSE-only remote is
  // not installable, so it is skipped rather than offered as a broken entry.
  const remote = s.remotes?.find(r => r.url && r.type !== 'sse')
  if (remote) return { spec: { url: remote.url }, transport: 'http' }
  const pkg = s.packages?.find(p => p.transport?.type === 'stdio')
  if (pkg) {
    const command =
      pkg.transport?.command ?? pkg.runtimeHint ?? (pkg.registryType ? PACKAGE_RUNNERS[pkg.registryType] : undefined)
    if (command && pkg.identifier) {
      const args = [
        ...(pkg.runtimeArguments ?? []).map(a => a.value).filter((v): v is string => !!v),
        pkg.identifier,
      ]
      return { spec: { command, args }, transport: 'stdio' }
    }
  }
  return null
}

/** Preview detail for one official-registry server — GET
 *  {base}/v0/servers/{id}/versions/latest mapped onto the preview face, with
 *  the install command derived from the resolved spec (stdio runner + args,
 *  or the remote url). Throws on network / HTTP failure so the caller decides
 *  the status. */
export async function mcpOfficialDetail(src: RegistrySource, id: string): Promise<McpServerDetail> {
  // The registry exposes detail under a version path only; the bare
  // /v0/servers/{id} form 404s for every server.
  const j = await httpGet<OfficialServer>(`${src.baseUrl}/v0/servers/${encodeURIComponent(id)}/versions/latest`)
  const s = j.server
  const resolved = specFromOfficial(s)
  let installCommand: string | undefined
  if (resolved) {
    installCommand =
      'command' in resolved.spec ? [resolved.spec.command, ...(resolved.spec.args ?? [])].join(' ') : resolved.spec.url
  }
  const repositoryUrl = typeof s.repository?.url === 'string' && s.repository.url ? s.repository.url : undefined
  // Same posture as ProviderPreview.icon — only absolute http(s) URLs ride.
  const iconSrc = s.icons?.find(i => i.src)?.src
  const icon = typeof iconSrc === 'string' && /^https?:\/\//i.test(iconSrc) ? iconSrc : undefined
  return {
    name: s.name,
    ...(icon ? { icon } : {}),
    ...(s.title ? { title: s.title } : {}),
    ...(s.description ? { description: s.description } : {}),
    ...(s.version ? { version: s.version } : {}),
    ...(s.readme ? { readme: s.readme } : {}),
    ...(repositoryUrl ? { repositoryUrl } : {}),
    ...(s.remotes?.length
      ? { remotes: s.remotes.map(r => ({ ...(r.type ? { type: r.type } : {}), url: r.url })) }
      : {}),
    ...(s.packages?.length
      ? {
        packages: s.packages.map(p => ({
          ...(p.registryType ? { registryType: p.registryType } : {}),
          ...(p.identifier ? { identifier: p.identifier } : {}),
          ...(p.runtimeHint ? { runtimeHint: p.runtimeHint } : {}),
        })),
      }
      : {}),
    ...(installCommand ? { installCommand } : {}),
    ...(resolved ? { spec: resolved.spec, transport: resolved.transport } : {}),
  }
}

async function mcpOfficialSearch(src: RegistrySource, q: string, signal?: AbortSignal): Promise<RegistryHit[]> {
  const query = q.trim()
  const tokens = searchTokens(query)
  // The registry rejects non-empty searches under 3 chars and matches by
  // server-name substring only: query with the longest searchable token and
  // enforce every token locally across name/id/description.
  const term = tokens.filter(t => t.length >= 3).sort((a, b) => b.length - a.length)[0]
  if (!term) return []
  // Dedupe by server.name, keeping the isLatest version (version=latest
  // should make every row latest, but older registries may ignore it).
  const byName = new Map<string, OfficialServer>()
  let cursor: string | undefined
  for (let page = 0; page < MCP_MAX_PAGES; page++) {
    const params = new URLSearchParams({
      limit: String(MCP_PAGE_LIMIT),
      search: term,
      version: 'latest',
    })
    if (cursor) params.set('cursor', cursor)
    const j = await httpGet<OfficialResp>(`${src.baseUrl}/v0/servers?${params.toString()}`, signal)
    for (const e of j.servers ?? []) {
      const n = e.server.name
      if (!n) continue
      const meta = e._meta?.['io.modelcontextprotocol.registry/official']
      if (meta?.status === 'deleted') continue
      const cur = byName.get(n)
      const curLatest = cur?._meta?.['io.modelcontextprotocol.registry/official']?.isLatest
      if (!cur || (!curLatest && meta?.isLatest)) byName.set(n, e)
    }
    cursor = j.metadata?.nextCursor
    if (!cursor) break
  }
  const scored: Array<{ hit: RegistryHit; score: number }> = []
  for (const e of byName.values()) {
    const s = e.server
    const resolved = specFromOfficial(s)
    const hit: RegistryHit = {
      id: s.name,
      identifier: s.name,
      registryId: src.id,
      name: s.title ?? s.name.split('/').pop() ?? s.name,
      description: s.description,
      source: s.name,
      trust: 'community' as const,
      ...(resolved ? { spec: resolved.spec, transport: resolved.transport } : {}),
    }
    const score = mcpMatchScore(hit, query, tokens)
    if (score === null) continue
    scored.push({ hit, score })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.hit.name.localeCompare(b.hit.name) || a.hit.id.localeCompare(b.hit.id))
    .slice(0, 50)
    .map(row => row.hit)
}

// MCP catalog adapter — in-memory filter over BUILTIN_MCP_ENTRIES.
// No external I/O; the entries are shipped inline in this module. Matching
// ignores source URLs (they caused false positives) and ranks name hits
// above description-only matches.
function catalogMcpSearch(q: string): RegistryHit[] {
  const query = q.trim()
  if (!query) return [...BUILTIN_MCP_ENTRIES]
  const tokens = searchTokens(query)
  return BUILTIN_MCP_ENTRIES
    .map(entry => ({ entry, score: mcpMatchScore(entry, query, tokens) }))
    .filter((row): row is { entry: RegistryHit; score: number } => row.score !== null)
    .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
    .map(row => row.entry)
}

// Aggregate search across all enabled sources of a kind.
export interface SearchSourceError {
  /** RegistrySource.id of the failed source. */
  registryId: string
  /** Display name of the failed source. */
  source: string
  /** Ready-to-display message (`<source name>: <cause>`). */
  message: string
  /** True when the source hit the per-source deadline. */
  timeout?: boolean
}

export interface SearchOutcome {
  results: RegistryHit[]
  errors: SearchSourceError[]
}

/** Parallel fan-out with overall deadline (hermes `unified_search`,
 *  `skills_hub.py:4196`).  Each source runs via its adapter; stragglers past
 *  the deadline are aborted and reported as a timeout error.  Results are
 *  deduplicated by `identifier`, preferring higher trust rank; MCP hits are
 *  also filtered/ranked by relevance across every source. */
export async function search(kind: RegistryKind, q: string): Promise<SearchOutcome> {
  const sources = await effectiveSources(kind)
  if (sources.length === 0) return { results: [], errors: [] }

  const results: RegistryHit[] = []
  const errors: SearchSourceError[] = []
  const SEARCH_TIMEOUT_MS = 15_000
  const TIMEOUT = Symbol('timeout')

  const jobs = sources.map(async (src): Promise<{ hits: RegistryHit[]; error?: SearchSourceError }> => {
    const controller = new AbortController()
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const adapter = src.adapter ?? (src.kind === 'skill' ? 'skillsh' : src.kind === 'mcp' ? 'official' : '')
      let searchP: Promise<RegistryHit[]>
      const custom = registeredAdapters.get(adapter)
      if (custom?.search) {
        searchP = custom.search(src, q)
      } else if (src.kind === 'skill') {
        const { SKILL_ADAPTERS } = await import('@lucky/skill/sources/index.js')
        const a = custom?.skill
          ?? (Object.hasOwn(SKILL_ADAPTERS, adapter) ? SKILL_ADAPTERS[adapter as SkillAdapter] : undefined)
        if (!a) throw new Error(`未注册的 skill 适配器 "${adapter}" — 由插件通过 ctx.adapters.register 注册`)
        searchP = a.search(src, q)
      } else if (src.kind === 'mcp') {
        if (adapter !== 'catalog' && adapter !== 'official') {
          throw new Error(`未注册的 MCP 适配器 "${adapter}" — 由插件通过 ctx.adapters.register 注册`)
        }
        searchP = adapter === 'catalog'
          ? Promise.resolve(catalogMcpSearch(q))
          : mcpOfficialSearch(src, q, controller.signal)
      } else {
        // Provider sources are plugin-defined adapters (registered above via
        // registerRegistryAdapter) — core ships no provider search source.
        throw new Error(`未注册的 provider 适配器 "${adapter}" — 由插件通过 ctx.adapters.register 注册`)
      }
      const outcome = await Promise.race([
        searchP,
        new Promise<typeof TIMEOUT>((resolve) => {
          timeout = setTimeout(() => {
            // Settle the race first so the abort's rejection cannot win it.
            resolve(TIMEOUT)
            controller.abort()
          }, SEARCH_TIMEOUT_MS)
        }),
      ])
      if (outcome === TIMEOUT) {
        const reason = `请求超时（${SEARCH_TIMEOUT_MS / 1000} 秒）`
        log.warn({ src: src.id, timeout: SEARCH_TIMEOUT_MS }, 'registry search timed out')
        return {
          hits: [],
          error: { registryId: src.id, source: src.name, message: `${src.name}: ${reason}`, timeout: true },
        }
      }
      return { hits: outcome }
    } catch (e) {
      log.warn({ src: src.id, err: errorMessage(e) }, 'registry search failed')
      return {
        hits: [],
        error: { registryId: src.id, source: src.name, message: `${src.name}: ${errorMessage(e)}` },
      }
    } finally {
      if (timeout !== undefined) clearTimeout(timeout)
    }
  })

  // `Promise.allSettled` never rejects and returns once every job settles
  // (either the adapter resolved, errored or the per-source timeout fired).
  const settled = await Promise.allSettled(jobs)
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') {
      results.push(...s.value.hits)
      if (s.value.error) errors.push(s.value.error)
    } else {
      const src = sources[i]
      errors.push({
        registryId: src.id,
        source: src.name,
        message: `${src.name}: ${errorMessage(s.reason)}`,
      })
    }
  })

  // Unified merge: dedupe by identifier, prefer higher trust rank
  // (hermes _TRUST_RANK: builtin=2, trusted=1, community=0).
  const seen = new Map<string, RegistryHit>()
  for (const r of results) {
    const key = r.identifier.toLowerCase()
    const cur = seen.get(key)
    if (!cur || (TRUST_RANK[r.trust] ?? 0) > (TRUST_RANK[cur.trust] ?? 0)) seen.set(key, r)
  }
  let merged = [...seen.values()]
  if (kind === 'mcp') {
    const tokens = searchTokens(q)
    if (tokens.length > 0) {
      const scored: Array<{ hit: RegistryHit; score: number }> = []
      for (const hit of merged) {
        const score = mcpMatchScore(hit, q, tokens)
        if (score !== null) scored.push({ hit, score })
      }
      scored.sort((a, b) =>
        b.score - a.score
        || (TRUST_RANK[b.hit.trust] ?? 0) - (TRUST_RANK[a.hit.trust] ?? 0)
        || a.hit.name.localeCompare(b.hit.name)
        || a.hit.id.localeCompare(b.hit.id))
      merged = scored.map(row => row.hit)
    }
  }
  return { results: merged, errors }
}

/** Resolve the skill adapter a source selected (install/preview dispatch).
 *  Unknown ids fail loud — a source must not silently install through a
 *  different adapter than the user picked. */
export async function resolveSkillAdapter(
  src: Pick<RegistrySource, 'adapter' | 'id'>,
): Promise<import('@lucky/skill/sources/types.js').SkillSourceAdapter> {
  const id = src.adapter ?? 'skillsh'
  const custom = registeredAdapters.get(id)
  if (custom?.skill) return custom.skill
  const { SKILL_ADAPTERS } = await import('@lucky/skill/sources/index.js')
  if (!Object.hasOwn(SKILL_ADAPTERS, id)) {
    throw new Error(`未注册的 skill 适配器 "${id}" — 由插件通过 ctx.adapters.register 注册`)
  }
  return SKILL_ADAPTERS[id as SkillAdapter]
}
