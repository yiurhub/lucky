import { errorMessage } from '@lucky/util-core/errors.js'
/**
 * Provider store + provider catalog.
 *
 * The durable facts belong to the connected agent engine: its provider
 * profiles (dsh's `llm-pi-ai` settings section), its credential store and its
 * own llm registry. This module keeps the lucky-shaped merged view in memory —
 * seeded at boot from the engine's `ctx.providers` seam, written through the
 * seam on every mutation, and refreshed when the seam reports a change. The
 * merged view stays synchronous for every consumer: the seam's rows are
 * snapshotted, never awaited per read.
 *
 * The adapter's lucky-only provider facts (presentation, non-chat rows, meta)
 * ride on the seam's rows. Custom `/v1/models` catalog fetches go through
 * `fetchCatalogCached` (TTL + single-flight), so a refresh is shared rather
 * than re-downloaded per request.
 */
import { getAgentRuntimeInfo } from '@lucky/agent-runtime'
import type {
  AgentContext,
  AgentDiscoveredModel,
  AgentProviderDiscoveryRequest,
  AgentProviderRow,
  AgentProvidersService,
} from '@lucky/agent-contract'
import { ProvidersRecordSchema, type Model, type Provider } from '@lucky/settings'
import type { RegistrySource } from '@lucky/registry'
import logger from '@lucky/util-core/logger.js'

const log = logger('providers')
const FETCH_TIMEOUT_MS = 30_000

// ── Local store (memory; durable state = the engine's provider seam) ──
interface StoreShape {
  /** Keyed by provider name; a lookup by a name the store lacks misses. */
  providers: Record<string, Provider | undefined>
}

/** Writable rows the engine's provider store carries, keyed by provider. */
let engineProviders: Record<string, Provider | undefined> = {}
/** Routes the engine's adapter ships without a store row behind them —
 *  read-only, and shadowed by any writable row of the same id. */
let shippedProviders: Record<string, Provider | undefined> = {}
let version = 0
let agentCtx: AgentContext | null = null
let providersService: AgentProvidersService | null = null
type StoreListener = () => void
const storeListeners = new Set<StoreListener>()

/** Monotonic mutation counter — cache keys fold it in. */
export function providersVersion(): number {
  return version
}

/** Subscribe to store mutations (programmatic writes and engine-seam
 *  refreshes). The callback fires after the store changed. */
export function onStoreChange(cb: StoreListener): () => void {
  storeListeners.add(cb)
  return () => storeListeners.delete(cb)
}

function notifyStoreChange(): void {
  version += 1
  for (const cb of [...storeListeners]) {
    try {
      cb()
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'providers store listener failed')
    }
  }
}

/** Read the in-memory store. Populated by {@link initProvidersBridge}; an
 *  uninitialized read sees an empty store. */
export function loadLocalStore(): StoreShape {
  return { providers: engineProviders }
}

// ── Engine bridge (the durable store) ────────────────────────────────

/** The engine's global default model, the one an unbound session's turn uses —
 *  the agent-default-model service, read live. Lucky keeps NO copy: this is
 *  the only accessor, so a picker, a health line and a turn can never disagree
 *  about which model is default.
 *
 *  Returns `provider/model` (lucky's id form), or '' while the host boots. */
export function getGlobalDefaultModel(): string {
  try {
    const current = agentCtx?.agentDefaultModel?.currentSelection()
    return current?.provider && current.model ? `${current.provider}/${current.model}` : ''
  } catch {
    // A disposed tree's service getter throws; a reader sees the booting value.
    return ''
  }
}

/** Move the global default to `provider/model` through the engine's OWN method
 *  (`agentDefaultModel.saveSelection`) — the same call dsh's model picker
 *  makes. Nothing is written lucky-side; there is nothing to keep in step. */
export async function setGlobalDefaultModel(modelId: string): Promise<string> {
  // First slash: a catalog model id may contain slashes, a provider id never does.
  const idx = modelId.indexOf('/')
  const provider = idx === -1 ? '' : modelId.slice(0, idx)
  const model = idx === -1 ? modelId : modelId.slice(idx + 1)
  let target: { saveSelection(selection: { provider: string; model: string }): Promise<void> } | undefined
  try {
    target = agentCtx?.agentDefaultModel
  } catch {
    target = undefined
  }
  if (!provider || !model || !target) throw new Error('global default model unavailable — dsh host not ready')
  await target.saveSelection({ provider, model })
  return modelId
}

/** One provider row as the engine seam takes it. Lucky's own provider fields
 *  ride along structurally: the seam's row type declares the durable half, and
 *  the adapter reads the rest it needs to persist in its own settings row. */
function providerRow(name: string, provider: Provider): AgentProviderRow {
  return { ...provider, id: name }
}

/** Lucky-only provider facts the adapter carries structurally on its rows. */
type LuckyEngineRow = AgentProviderRow & {
  icon?: string
  iconColor?: string
  category?: string
  apiKeyField?: string
  providerType?: string
  websiteUrl?: string
  meta?: Provider['meta']
}

/** One engine model row as lucky's Model. */
function modelOf(m: AgentProviderRow['models'][number]): Model {
  const model: Model = { id: m.id, name: m.name, input: m.input as Model['input'] }
  if (typeof m.contextWindow === 'number') model.contextWindow = m.contextWindow
  if (typeof m.maxTokens === 'number') model.maxTokens = m.maxTokens
  if (Array.isArray(m.output)) model.output = m.output as Model['output']
  if (m.cost) model.cost = m.cost
  if (typeof m.url === 'string') model.url = m.url
  if (m.effort !== undefined) model.effort = m.effort
  if (m.reasoningEfforts !== undefined) model.reasoningEfforts = m.reasoningEfforts
  return model
}

/** Overlay the lucky-only facts the adapter carries on a row. */
function withLuckyFacts<T extends Provider>(provider: T, row: LuckyEngineRow): T {
  if (row.icon) provider.icon = row.icon
  if (row.iconColor) provider.iconColor = row.iconColor
  if (row.category) provider.category = row.category as Provider['category']
  if (row.apiKeyField) provider.apiKeyField = row.apiKeyField as Provider['apiKeyField']
  if (row.providerType) provider.providerType = row.providerType
  if (row.websiteUrl) provider.websiteUrl = row.websiteUrl
  if (row.meta) provider.meta = row.meta
  return provider
}

/** Adopt one engine row into the snapshot. */
function engineProvider(row: AgentProviderRow): Provider {
  const next: Provider = {
    baseUrl: row.baseUrl,
    apiKey: row.apiKey ?? '',
    api: row.api,
    models: row.models.map(modelOf),
  }
  if (row.displayName) next.displayName = row.displayName
  return withLuckyFacts(next, row as LuckyEngineRow)
}

/** Project one adapter-shipped route as a read-only provider row. */
function shippedProvider(row: AgentProviderRow): Provider {
  const provider: Provider = {
    baseUrl: row.baseUrl,
    apiKey: row.apiKey ?? '',
    api: row.api,
    ...(row.displayName ? { displayName: row.displayName } : {}),
    models: row.models.map(modelOf),
  }
  return withLuckyFacts(provider, row as LuckyEngineRow)
}

/** Rebuild the synchronous snapshot from the engine's rows. A snapshot that
 *  did not change does not bump the version. */
function applyEngineRows(rows: AgentProviderRow[]): void {
  const engine: Record<string, Provider> = {}
  const shipped: Record<string, Provider> = {}
  for (const row of rows) {
    if (row.readOnly) shipped[row.id] = shippedProvider(row)
    else engine[row.id] = engineProvider(row)
  }
  if (JSON.stringify({ engine, shipped }) === JSON.stringify({ engine: engineProviders, shipped: shippedProviders })) {
    return
  }
  engineProviders = engine
  shippedProviders = shipped
  notifyStoreChange()
}

/** One watch per booted tree: Cordis hands out a fresh traceable proxy per
 *  service access, so the subscription is keyed by the runtime generation,
 *  never by the service object; a supervised restart re-arms it through the
 *  boot hook. */
let watchedGeneration: number | undefined

function ensureWatch(svc: AgentProvidersService): void {
  if (!svc.watch) return
  const generation = getAgentRuntimeInfo().generation
  if (watchedGeneration === generation) return
  watchedGeneration = generation
  svc.watch((rows) => { applyEngineRows(rows) })
}

/** Boot the bridge: read the engine's rows and follow the seam. Throws when
 *  the engine is unavailable — the connected engine is the only runtime form. */
export async function initProvidersBridge(getCtx: () => Promise<AgentContext>): Promise<void> {
  const ctx = await getCtx()
  agentCtx = ctx
  // Cordis service property access throws for an absent service; the seam is
  // required here, so turn that into the documented fail-loud message.
  let svc: AgentProvidersService | undefined
  try {
    svc = ctx.providers
  } catch {
    svc = undefined
  }
  if (!svc) throw new Error('agent runtime has no provider service')
  providersService = svc
  ensureWatch(svc)
  // `list()` awaits the adapter's one-time projection heal, so the first turn
  // already reads the healed rows.
  applyEngineRows(await svc.list())
}

// ── Effective (merged) accessors ─────────────────────────────────────

/** Legacy wire-protocol spellings → the cc-switch `ClaudeApiFormat` vocabulary
 *  (anthropic / openai_chat / openai_responses / gemini_native) the store now
 *  speaks. Normalized at the merged-view choke point so every consumer (LLM
 *  factory, probes, api routes) sees one vocabulary while pre-migration data on
 *  disk keeps working. */
const API_ALIASES: Record<string, string> = {
  'anthropic-messages': 'anthropic',
  openai: 'openai_chat',
  ollama: 'openai_chat',
}

export type ProviderSource = 'local' | 'default'

export interface EffectiveProvider extends Provider {
  /** "local" = from the engine's provider seam, editable; "default" = a route
   *  the engine's adapter ships, read-only and backed by no store row */
  source: ProviderSource
}

/** Merged view: engine rows plus the adapter-shipped routes as read-only rows.
 *  Per-provider source flag tells the UI which rows are editable. */
let effectiveCache: { version: number; rows: Record<string, EffectiveProvider> } | undefined

/** Merged view, memoized on the store's mutation counter — consumers read it
 *  several times per request/turn. */
export function getEffectiveProviders(): Record<string, EffectiveProvider> {
  if (effectiveCache?.version === version) return effectiveCache.rows
  const out: Record<string, EffectiveProvider> = {}
  for (const [name, localP] of Object.entries(engineProviders)) {
    if (localP) out[name] = { ...localP, source: 'local' }
  }
  // Adapter-shipped routes ride along as read-only rows. They exist in no
  // store, so a local row of the same id shadows them and nothing can
  // write them back out.
  for (const [name, d] of Object.entries(shippedProviders)) {
    if (d && !(name in out)) out[name] = { ...d, source: 'default' }
  }
  for (const name of Object.keys(out)) {
    out[name] = {
      ...out[name],
      api: API_ALIASES[out[name].api] ?? out[name].api,
    }
  }
  effectiveCache = { version, rows: out }
  return out
}

export function getEffectiveProvider(name: string): EffectiveProvider | undefined {
  return getEffectiveProviders()[name]
}

export function getEffectiveModelConfig(
  modelId: string,
): { provider: string; model: Model; source: ProviderSource } | undefined {
  const parts = modelId.split('/')
  const providerKey = parts.length === 2 ? parts[0] : null
  const modelKey = parts.length === 2 ? parts[1] : modelId
  const all = getEffectiveProviders()
  // A named provider the merged view lacks stays a miss here, so the row is optional.
  const providers: Record<string, EffectiveProvider | undefined> = providerKey
    ? { [providerKey]: all[providerKey] }
    : all
  for (const [name, p] of Object.entries(providers)) {
    if (!p) continue
    const m = p.models.find(x => x.id === modelKey)
    if (m) return { provider: name, model: m, source: p.source }
  }
  return undefined
}

// ── CRUD (write-through: the agent seam is the durable store) ─────────
/** Validate a Provider payload against the schema. Returns the parsed
 *  value (with defaults filled) or throws ZodError. */
function parseProvider(name: string, payload: unknown): Provider {
  const wrapped = { [name]: payload }
  const parsed = ProvidersRecordSchema.parse(wrapped)
  return parsed[name]
}

function requireService(): AgentProvidersService {
  if (!providersService) throw new Error('agent runtime has no provider service')
  return providersService
}

/** Commit only after the engine's provider store accepted the write: the
 *  snapshot mirrors the seam instead of racing it, and a refusal reaches the
 *  caller instead of being logged as a ghost row in memory. */
async function commitProvider(
  name: string,
  provider: Provider,
  write: (svc: AgentProvidersService, row: AgentProviderRow) => Promise<void>,
): Promise<Provider> {
  const svc = requireService()
  await write(svc, providerRow(name, provider))
  engineProviders[name] = provider
  notifyStoreChange()
  return provider
}

export async function addProvider(name: string, payload: unknown): Promise<Provider> {
  const provider = parseProvider(name, payload)
  if (engineProviders[name]) throw new Error(`Provider "${name}" already exists`)
  return commitProvider(name, provider, (svc, row) => svc.add(row))
}

export async function updateProvider(name: string, payload: unknown): Promise<Provider> {
  const provider = parseProvider(name, payload)
  return commitProvider(name, provider, (svc, row) => svc.update(name, row))
}

/** Persist a provider's lucky meta (its usage query) through the seam through
 *  the adapter; undefined clears it. Works for shipped routes too. */
export async function setProviderMeta(name: string, meta: Provider['meta'] | undefined): Promise<void> {
  const svc = requireService()
  if (!svc.setMeta) throw new Error('agent runtime has no provider metadata writer')
  await svc.setMeta(name, meta as Record<string, unknown> | undefined)
  const provider = engineProviders[name] ?? shippedProviders[name]
  if (provider) {
    if (meta && Object.keys(meta).length > 0) provider.meta = meta
    else Reflect.deleteProperty(provider, 'meta')
  }
  notifyStoreChange()
}

export async function deleteProvider(name: string): Promise<void> {
  if (!engineProviders[name]) throw new Error(`Provider "${name}" not found`)
  const svc = requireService()
  await svc.remove(name)
  Reflect.deleteProperty(engineProviders, name)
  notifyStoreChange()
}

/** Ask the connected agent engine's provider seam which models a draft
 *  provider endpoint serves. Engine-neutral: each adapter implements the
 *  discovery against its own provider layer. */
export async function discoverProviderModels(
  request: AgentProviderDiscoveryRequest,
  signal?: AbortSignal,
): Promise<AgentDiscoveredModel[]> {
  const svc = requireService()
  if (svc.discoverModels === undefined) throw new Error('当前 agent 不支持模型列表发现')
  return await svc.discoverModels(request, signal)
}

// ── Catalog (custom /v1/models sources) ──────────────────────────────
/** Per-model cost shape (USD per 1M tokens). */
interface CatalogCost {
  input?: number
  output?: number
  cache_read?: number
  cache_write?: number
}
interface CatalogLimit {
  context?: number
  output?: number
}
interface CatalogModalities {
  input?: string[]
  output?: string[]
}
interface CatalogModel {
  id: string
  name?: string
  cost?: CatalogCost
  limit?: CatalogLimit
  modalities?: CatalogModalities
  tool_call?: boolean
}
interface CatalogProvider {
  id: string
  name?: string
  api?: string
  env?: string[]
  npm?: string
  /** Vendor docs / homepage / brand links, when the source carries them. */
  doc?: string
  docs?: string
  website_url?: string
  website?: string
  icon?: string
  logo_url?: string
  models: Record<string, CatalogModel | undefined>
}
type Catalog = Record<string, CatalogProvider | undefined>

const PROTOCOL_INFER: Record<string, Provider['api']> = {
  anthropic: 'anthropic',
  ollama: 'openai_chat',
  openai: 'openai_chat',
  google: 'gemini_native',
}

function inferProtocol(providerId: string): Provider['api'] {
  return PROTOCOL_INFER[providerId] ?? 'openai_chat'
}

async function fetchOnce(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)
  return res.json()
}

/** Per-adapter fetcher. Returns a normalized `Catalog` for an OpenAI/Anthropic
 *  `/v1/models` source. Those endpoints only return model IDs — no cost or
 *  context-window info — so the resulting entries have empty pricing/window
 *  fields; the user fills those in via the add modal. The internal timeout
 *  abort merges with an optional caller signal. */
export async function fetchCatalog(
  baseUrl: string,
  adapter: 'openai' | 'anthropic',
  signal?: AbortSignal,
): Promise<Catalog> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  const c = signal ? AbortSignal.any([signal, timeout]) : timeout
  const r = (await fetchOnce(baseUrl, c)) as { data?: Array<{ id: string; display_name?: string }> }
  const rows = (r.data ?? []).filter(m => m.id)
  const models: Record<string, CatalogModel> = {}
  for (const m of rows) models[m.id] = { id: m.id, name: m.display_name ?? m.id }
  const providerId = adapter
  return { [providerId]: { id: providerId, name: providerId, models } }
}

// ── Catalog cache ────────────────────────────────────────────────────
// /catalog and the detail route share one entry per adapter:baseUrl instead of
// re-fetching per request. In-memory TTL + single-flight (a remote list has no
// mtime, so file-mtime caching doesn't apply) — same pattern as the github
// skill adapter's index cache.
const CATALOG_TTL_MS = 3600_000
const catalogCache = new Map<string, { ts: number; catalog: Catalog }>()
const catalogInflight = new Map<string, Promise<Catalog>>()

/** TTL-cached + single-flight {@link fetchCatalog}. Concurrent callers await
 *  the same in-flight request; a failure is never cached, so the next caller
 *  refetches. */
export async function fetchCatalogCached(
  baseUrl: string,
  adapter: 'openai' | 'anthropic',
  signal?: AbortSignal,
): Promise<Catalog> {
  const key = `${adapter}:${baseUrl}`
  const hit = catalogCache.get(key)
  if (hit && Date.now() - hit.ts < CATALOG_TTL_MS) return hit.catalog
  const inflight = catalogInflight.get(key)
  if (inflight) return inflight
  const job = fetchCatalog(baseUrl, adapter, signal)
    .then((catalog) => {
      catalogCache.set(key, { ts: Date.now(), catalog })
      return catalog
    })
    .finally(() => catalogInflight.delete(key))
  catalogInflight.set(key, job)
  return job
}

export interface CatalogEntry {
  providerId: string
  providerName: string
  model: {
    id: string
    name: string
    cost?: Provider['models'][number]['cost']
    contextWindow?: number
    maxTokens?: number
    /** Input + output modalities, mirrored from the catalog source verbatim.
     *  Frontend's catalog-search renders these as pills so the user
     *  can see which modalities a hit supports before adding it. */
    input: string[]
    output?: string[]
    toolCall: boolean
  }
  baseUrl: string
  api: Provider['api']
}

/** Convert one (provider, model) catalog entry to a "preview payload"
 *  the add form can pre-fill. Pulls modalities through to the schema
 *  (image/audio/video/etc.) — the universal schema accepts whatever
 *  the source reports. */
export function catalogToProvider(
  providerId: string,
  p: CatalogProvider,
  modelId: string,
): { providerPayload: Record<string, unknown>; model: Model } | null {
  const m = p.models[modelId]
  if (!m) return null
  const rawInput = (m.modalities?.input ?? []).filter(
    (s): s is 'text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding' =>
      s === 'text' || s === 'tts' || s === 'image' || s === 'audio' || s === 'video' || s === 'embedding',
  )
  const input = rawInput.length > 0 ? rawInput : ['text']
  const rawOutput = (m.modalities?.output ?? []).filter(
    (s): s is 'text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding' =>
      s === 'text' || s === 'tts' || s === 'image' || s === 'audio' || s === 'video' || s === 'embedding',
  )
  const model: Model = {
    id: m.id,
    name: m.name ?? m.id,
    input: input as Model['input'],
    effort: true,
    ...(rawOutput.length > 0 ? { output: rawOutput } : {}),
    ...(m.cost
      ? {
        cost: {
          input: m.cost.input ?? 0,
          output: m.cost.output ?? 0,
          cacheRead: m.cost.cache_read ?? 0,
          cacheWrite: m.cost.cache_write ?? 0,
        },
      }
      : {}),
    ...(m.limit?.context ? { contextWindow: m.limit.context } : {}),
    ...(m.limit?.output ? { maxTokens: m.limit.output } : {}),
  }
  const providerPayload: Record<string, unknown> = {
    baseUrl: p.api ?? '',
    apiKey: '',
    api: inferProtocol(providerId),
    models: [model],
  }
  return { providerPayload, model }
}

/** Local filter over an already-fetched catalog. */
export function searchCatalog(catalog: Catalog, query: string): CatalogEntry[] {
  const q = query.trim().toLowerCase()
  const out: CatalogEntry[] = []
  for (const [pid, p] of Object.entries(catalog)) {
    if (!p) continue
    for (const [mid, m] of Object.entries(p.models)) {
      if (!m) continue
      if (q && !`${pid}/${mid}`.toLowerCase().includes(q) && !(m.name ?? '').toLowerCase().includes(q)) continue
      const conv = catalogToProvider(pid, p, mid)
      if (!conv) continue
      out.push({
        providerId: pid,
        providerName: p.name ?? pid,
        baseUrl: conv.providerPayload.baseUrl as string,
        api: conv.providerPayload.api as Provider['api'],
        model: {
          id: conv.model.id,
          name: conv.model.name,
          input: conv.model.input,
          ...(conv.model.output ? { output: conv.model.output } : {}),
          cost: conv.model.cost,
          contextWindow: conv.model.contextWindow,
          maxTokens: conv.model.maxTokens,
          toolCall: !!m.tool_call,
        },
      })
    }
  }
  return out
}

// ── Provider preview (hub detail view) ──────────────────────────────

/** Provider preview payload — the route wraps it with kind/providerId into
 *  the desktop contract. */
export interface ProviderDetail {
  providerName: string
  baseUrl?: string
  api?: string
  docsUrl?: string
  websiteUrl?: string
  icon?: string
  /** Backend-relative URL of a source-served icon (cc-switch extraction). */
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

// Sibling rows are navigation, not data — the list is capped.
const SIBLING_MODEL_CAP = 50

/** One provider's deep preview row for the code-defined `/v1/models` catalog
 *  adapters: openai/anthropic pull the provider node out of their cached dump
 *  (no network on read). Plugin-registered provider adapters supply their own
 *  detail hook and are dispatched by the route before this fallback; unknown
 *  or removed adapters answer null without fetching. */
export async function catalogDetail(
  src: RegistrySource,
  providerId: string,
  modelId?: string,
): Promise<ProviderDetail | null> {
  const adapter = src.adapter
  if (adapter !== 'openai' && adapter !== 'anthropic') return null
  const api: 'openai' | 'anthropic' = adapter === 'openai' ? 'openai' : 'anthropic'
  const catalog = await fetchCatalogCached(src.baseUrl, api)
  const p = catalog[providerId]
  if (!p) return null
  const absUrl = (u: string | undefined): u is string => !!u && /^https?:\/\//i.test(u)
  const docsUrl = [p.doc, p.docs].find(absUrl)
  const websiteUrl = [p.website_url, p.website].find(absUrl)
  const iconUrl = [p.icon, p.logo_url].find(absUrl)
  const m = modelId ? p.models[modelId] : undefined
  const input = m?.modalities?.input
  const output = m?.modalities?.output
  return {
    providerName: p.name ?? providerId,
    api: inferProtocol(providerId),
    ...(docsUrl ? { docsUrl } : {}),
    ...(websiteUrl ? { websiteUrl } : {}),
    ...(iconUrl ? { icon: iconUrl } : {}),
    ...(m
      ? {
        model: {
          id: m.id,
          name: m.name ?? m.id,
          ...(m.limit?.context ? { contextWindow: m.limit.context } : {}),
          ...(m.limit?.output ? { maxTokens: m.limit.output } : {}),
          ...(input?.length ? { input } : {}),
          ...(output?.length ? { output } : {}),
          toolCall: !!m.tool_call,
          ...(m.cost
            ? {
              cost: {
                input: m.cost.input ?? 0,
                output: m.cost.output ?? 0,
                ...(m.cost.cache_read !== undefined ? { cacheRead: m.cost.cache_read } : {}),
                ...(m.cost.cache_write !== undefined ? { cacheWrite: m.cost.cache_write } : {}),
              },
            }
            : {}),
        },
      }
      : {}),
    siblingModels: Object.values(p.models)
      .filter((s): s is CatalogModel => !!s)
      .slice(0, SIBLING_MODEL_CAP)
      .map(s => ({
        id: s.id,
        ...(s.name ? { name: s.name } : {}),
        ...(s.limit?.context ? { contextWindow: s.limit.context } : {}),
        ...(s.limit?.output ? { maxTokens: s.limit.output } : {}),
      })),
  }
}

// ── Helpers re-exported for callers ──────────────────────────────────
