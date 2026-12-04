import { errorMessage } from '@lucky/util-core/errors.js'
/**
 * Provider store + models.dev catalog.
 *
 * The durable facts belong to the connected agent engine: its provider
 * profiles (dsh's `llm-pi-ai` settings section), its credential store and its
 * own llm registry. This module keeps the lucky-shaped merged view in memory —
 * seeded at boot from the engine's `ctx.providers` seam (or from a first-boot
 * providers.json import, which is then deleted), written through the seam on
 * every mutation, and refreshed when the seam reports a change. The merged view
 * stays synchronous for every consumer: the seam's rows are snapshotted, never
 * awaited per read.
 *
 * `loadConfig().models.providers` remains a read-only seed merged at access
 * time. `~/.lucky/provider-models.json` is the adapter's sidecar for the rows
 * its provider section cannot carry; it is read here as one more merge source.
 * Catalog fetches go through `fetchCatalogCached` (TTL + single-flight), so a
 * models.dev refresh is shared rather than re-downloaded per request.
 */
import { existsSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { getAgentRuntimeInfo } from '@lucky/agent-runtime'
import type { AgentContext, AgentProviderRow, AgentProvidersService } from '@lucky/agent-contract'
import { getPreset, CURATED_MODELS } from './presets.js'
import { deriveKeyRef } from './key-ref.js'
import { getLuckyDir } from '@lucky/home-paths'
import { loadConfig } from '@lucky/settings/store.js'
import { ProvidersRecordSchema, type Model, type Provider } from '@lucky/settings'
import type { RegistrySource } from '@lucky/registry'
import logger from '@lucky/util-core/logger.js'

const log = logger('providers')
const STORE_FILE = join(getLuckyDir(), 'providers.json')

/** The adapter's sidecar for the rows its provider section cannot carry —
 *  every non-chat model (tts / image / video / audio / embedding), a provider
 *  whose models are all non-chat, and provider-level art. Read here as a merge
 *  source; the adapter owns the writes. */
const SIDE_FILE = join(getLuckyDir(), 'provider-models.json')

/** The whole sidecar. Unreadable reads as empty — a broken file must not cost
 *  the providers the engine still carries. */
function loadSide(): Record<string, Provider> {
  try {
    const raw: unknown = JSON.parse(readFileSync(SIDE_FILE, 'utf-8'))
    return raw !== null && typeof raw === 'object' ? (raw as Record<string, Provider>) : {}
  } catch {
    return {}
  }
}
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
/** Rows the engine's section cannot carry, keyed by provider. Seeded from the
 *  sidecar at boot and refreshed on every programmatic write; the adapter
 *  persists the file. A provider whose models are all non-chat exists only
 *  here, so it stays in the writable view. */
let sideProviders: Record<string, Provider | undefined> = {}
let version = 0
let agentCtx: AgentContext | null = null
let providersService: AgentProvidersService | null = null
type StoreListener = () => void
const storeListeners = new Set<StoreListener>()

/** Monotonic mutation counter — cache keys fold it in instead of a file
 *  mtime (providers.json no longer exists). */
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
 *  the adapter reads the rest it needs to persist the sidecar. */
function providerRow(name: string, provider: Provider): AgentProviderRow {
  return { ...provider, id: name }
}

/** Adopt one engine row into the snapshot: the section's facts overlaid on the
 *  sidecar row, which keeps the provider-level fields the projection never
 *  writes (icon / category / websiteUrl) and the rows the section drops
 *  outright. */
function engineProvider(row: AgentProviderRow): Provider {
  const prev = sideProviders[row.id]
  const seen = new Set<string>()
  const models: Model[] = row.models.map((m) => {
    seen.add(m.id)
    const model: Model = {
      ...prev?.models.find(x => x.id === m.id),
      id: m.id,
      name: m.name,
      input: m.input as Model['input'],
    }
    if (typeof m.contextWindow === 'number') model.contextWindow = m.contextWindow
    if (typeof m.maxTokens === 'number') model.maxTokens = m.maxTokens
    if (Array.isArray(m.output)) model.output = m.output as Model['output']
    if (m.cost) model.cost = m.cost
    if (typeof m.url === 'string') model.url = m.url
    if (m.effort !== undefined) model.effort = m.effort
    return model
  })
  models.push(...(prev?.models ?? []).filter(m => !seen.has(m.id)))
  const next: Provider = {
    ...prev,
    baseUrl: row.baseUrl,
    apiKey: row.apiKey ?? '',
    api: row.api,
    models,
  }
  if (row.displayName) next.displayName = row.displayName
  else Reflect.deleteProperty(next, 'displayName')
  return next
}

/** Presentation the contract has no slot for. The adapter's shipped rows carry
 *  it structurally; preset art is the only source, since no engine seam carries
 *  a route's brand. */
type PresentationRow = AgentProviderRow & {
  icon?: string
  iconColor?: string
  category?: string
  websiteUrl?: string
}

/** Project one adapter-shipped route as a read-only provider row. */
function shippedProvider(row: AgentProviderRow): Provider {
  const presentation = row as PresentationRow
  return {
    baseUrl: row.baseUrl,
    apiKey: row.apiKey ?? '',
    api: row.api,
    ...(row.displayName ? { displayName: row.displayName } : {}),
    ...(presentation.icon ? { icon: presentation.icon } : {}),
    ...(presentation.iconColor ? { iconColor: presentation.iconColor } : {}),
    ...(presentation.category ? { category: presentation.category as Provider['category'] } : {}),
    ...(presentation.websiteUrl ? { websiteUrl: presentation.websiteUrl } : {}),
    models: row.models.map(m => ({ ...m, input: m.input as Model['input'] }) as Model),
  }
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
  // A provider the section dropped whole (all non-chat models) exists only on
  // the sidecar and survives on it alone.
  for (const [key, provider] of Object.entries(sideProviders)) {
    if (provider && !(key in engine)) engine[key] = provider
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

/** Boot the bridge: one-time providers.json import (file deleted after), or
 *  seed the sidecar and read the engine's rows, then follow the seam. Throws
 *  when the engine is unavailable — the connected engine is the only runtime
 *  form. */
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
  sideProviders = {}
  if (existsSync(STORE_FILE)) {
    // One-time migration: import, project, then remove the file — no fallback
    // read path remains after this. A provider whose write fails is logged and
    // skipped (the seam's own writes are best-effort, as before); the file is
    // deleted either way, like every previous boot.
    let raw: { providers?: Record<string, Provider | undefined> } = {}
    try {
      raw = JSON.parse(readFileSync(STORE_FILE, 'utf-8')) as { providers?: Record<string, Provider | undefined> }
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'providers.json unreadable — importing nothing')
    }
    let imported = 0
    for (const [key, provider] of Object.entries(raw.providers ?? {})) {
      if (!provider) continue
      // The in-memory row stays whole for this boot; the adapter persists the
      // rows its section cannot carry.
      sideProviders[key] = provider
      try {
        await svc.add(providerRow(key, provider))
        if (provider.apiKey) await svc.setApiKey(key, provider.apiKey)
        imported++
      } catch (e) {
        log.warn({ err: errorMessage(e), key }, 'provider import failed')
      }
    }
    try {
      rmSync(STORE_FILE, { force: true })
      rmSync(`${STORE_FILE}.bak`, { force: true })
    } catch {
      /* best-effort removal */
    }
    log.info({ imported }, 'providers.json imported through the agent provider seam and deleted')
  } else {
    // Seed the sidecar first: the merge below overlays the engine's rows on
    // whatever the section cannot carry. A provider the section dropped whole
    // survives on the sidecar alone, its key resolved by the same ref the
    // adapter writes.
    for (const [key, row] of Object.entries(loadSide())) {
      let apiKey = ''
      try {
        apiKey = (await ctx.credentials?.resolve(deriveKeyRef(key)))?.value ?? ''
      } catch {
        /* unreadable ref — keyless until a key is stored */
      }
      sideProviders[key] = { ...row, apiKey }
    }
  }
  ensureWatch(svc)
  // `list()` awaits the adapter's one-time projection heal, so the first turn
  // already reads the healed rows (the old bridge healed inside this step).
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

export type ProviderSource = 'seed' | 'local' | 'default'

export interface EffectiveProvider extends Provider {
  /** "seed" = sourced from config.json, read-only; "local" = from the engine's
   *  provider seam, editable; "default" = a route the engine's adapter ships,
   *  read-only and backed by no store row */
  source: ProviderSource
}

/** Merged view: config.json seeds + engine rows (latter wins), plus the
 *  adapter-shipped routes as read-only rows. Per-provider source flag tells the
 *  UI which rows are editable. */
export function getEffectiveProviders(): Record<string, EffectiveProvider> {
  const cfg = loadConfig()
  const seed = cfg.models.providers
  const out: Record<string, EffectiveProvider> = {}
  for (const [name, p] of Object.entries(seed)) out[name] = { ...p, source: 'seed' }
  for (const [name, localP] of Object.entries(engineProviders)) {
    if (!localP) continue
    if (!(name in out)) {
      out[name] = { ...localP, source: 'local' }
    } else {
      const seedP = out[name]
      const seedModelsById = new Map(seedP.models.map(m => [m.id, m]))
      const mergedModels: Model[] =
        localP.models.length > 0
          ? localP.models.map(m => (seedModelsById.get(m.id) ? { ...seedModelsById.get(m.id), ...m } : m))
          : seedP.models
      out[name] = { ...seedP, ...localP, models: mergedModels, source: 'seed' }
    }
  }
  // Adapter-shipped routes ride along as read-only rows. They exist in no
  // store, so a seed/local row of the same id shadows them and nothing can
  // write them back out.
  for (const [name, d] of Object.entries(shippedProviders)) {
    if (d && !(name in out)) out[name] = { ...d, source: 'default' }
  }
  for (const name of Object.keys(out)) {
    // Brand fallback: rows that reach the merged view without art still render
    // with the curated provider preset art.
    const preset = out[name].icon ? undefined : getPreset(name)
    out[name] = {
      ...out[name],
      ...(preset ? { icon: preset.icon, iconColor: preset.iconColor } : {}),
      api: API_ALIASES[out[name].api] ?? out[name].api,
    }
  }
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

// ── CRUD (memory write-through; the seam is the durable store) ───────
/** Validate a Provider payload against the schema. Returns the parsed
 *  value (with defaults filled) or throws ZodError. */
function parseProvider(name: string, payload: unknown): Provider {
  const wrapped = { [name]: payload }
  const parsed = ProvidersRecordSchema.parse(wrapped)
  return parsed[name]
}

function commitProvider(
  name: string,
  provider: Provider,
  write: (svc: AgentProvidersService, row: AgentProviderRow) => Promise<void>,
): Provider {
  engineProviders[name] = provider
  sideProviders[name] = provider
  notifyStoreChange()
  const svc = providersService
  if (svc) {
    void write(svc, providerRow(name, provider)).catch((e: unknown) => {
      log.warn({ err: errorMessage(e), name }, 'provider write rejected')
    })
  }
  return provider
}

export function addProvider(name: string, payload: unknown): Provider {
  const provider = parseProvider(name, payload)
  if (engineProviders[name]) throw new Error(`Provider "${name}" already exists`)
  return commitProvider(name, provider, (svc, row) => svc.add(row))
}

export function updateProvider(name: string, payload: unknown): Provider {
  const provider = parseProvider(name, payload)
  return commitProvider(name, provider, (svc, row) => svc.update(name, row))
}

export function deleteProvider(name: string): void {
  if (!engineProviders[name]) throw new Error(`Provider "${name}" not found`)
  Reflect.deleteProperty(engineProviders, name)
  Reflect.deleteProperty(sideProviders, name)
  notifyStoreChange()
  const svc = providersService
  if (svc) {
    void svc.remove(name).catch((e: unknown) => {
      log.warn({ err: errorMessage(e), name }, 'provider delete rejected')
    })
  }
}

// ── Authenticated model probe (lucky init) ───────────────────────────
export type FetchProviderModelsResult =
  { ok: true; models: string[]; resolvedBaseUrl: string } | { ok: false; error: string }

/** Build the auth headers for a provider's `/models` probe. OpenAI-compatible
 *  uses `Authorization: Bearer`; Anthropic Messages uses the slot its
 *  `apiKeyField` names — `Authorization: Bearer` (cc-switch ANTHROPIC_AUTH_TOKEN,
 *  what most relays validate) or `x-api-key` — plus the required
 *  `anthropic-version`; Gemini native uses `x-goog-api-key`. The auth header is
 *  omitted entirely when there's no key — some servers reject a bare value. */
function probeHeaders(
  api: Provider['api'],
  apiKey: string,
  apiKeyField?: Provider['apiKeyField'],
): Record<string, string> {
  if (api === 'anthropic') {
    return apiKeyField === 'ANTHROPIC_AUTH_TOKEN' && apiKey
      ? { Authorization: `Bearer ${apiKey}`, 'anthropic-version': '2023-06-01' }
      : { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
  }
  if (api === 'gemini_native') {
    return apiKey ? { 'x-goog-api-key': apiKey } : {}
  }
  const h: Record<string, string> = {}
  if (apiKey) h['Authorization'] = `Bearer ${apiKey}`
  return h
}

/** Authenticated `/models` probe — hermes `probe_api_models` (`models.py:3552`)
 *  port. Doubles as the wizard's connectivity test. Tries `<base>/models`, and
 *  if the base isn't already a `/v1` path, retries `<base>/v1/models` (hermes
 *  `/v1`-toggle: some servers expose the list only under `/v1`). Parses
 *  `data[].id`. 30s timeout, never throws — returns `{ok:false,error}` so the
 *  wizard can warn + fall back to manual entry instead of hard-failing. */
export async function fetchProviderModels(
  baseUrl: string,
  apiKey: string,
  api: Provider['api'],
  apiKeyField?: Provider['apiKeyField'],
): Promise<FetchProviderModelsResult> {
  const base = baseUrl.replace(/\/+$/, '')
  const candidates = [`${base}/models`]
  if (!/\/v1$/i.test(base)) candidates.push(`${base}/v1/models`)
  const headers = probeHeaders(api, apiKey, apiKeyField)

  const ctrl = new AbortController()
  const timer = setTimeout(() => { ctrl.abort() }, FETCH_TIMEOUT_MS)
  try {
    let lastErr = 'no endpoint tried'
    for (const url of candidates) {
      try {
        const res = await fetch(url, { signal: ctrl.signal, headers })
        if (!res.ok) {
          lastErr = `${url} → HTTP ${res.status} ${res.statusText}`
          continue
        }
        // Two vendor shapes: OpenAI-style `{ data: [{ id }] }` and
        // `{ models: [id | { id }] }`. Anything else yields no ids.
        const body = (await res.json()) as {
          data?: Array<{ id?: unknown }>
          models?: Array<string | { id?: unknown }>
        }
        const ids: string[] = Array.isArray(body.data)
          ? body.data.map(m => m.id).filter((x): x is string => typeof x === 'string')
          : Array.isArray(body.models)
            ? body.models
              .map(m => (typeof m === 'string' ? m : m.id))
              .filter((x): x is string => typeof x === 'string')
            : []
        if (ids.length === 0) {
          lastErr = `${url} → empty model list`
          continue
        }
        return { ok: true, models: ids, resolvedBaseUrl: url.replace(/\/models$/, '') }
      } catch (e) {
        const timedOut = e instanceof Error && e.name === 'AbortError'
        lastErr = `${url} → ${timedOut ? 'timed out' : errorMessage(e)}`
      }
    }
    return { ok: false, error: lastErr }
  } finally {
    clearTimeout(timer)
  }
}

// ── Catalog (models.dev) ─────────────────────────────────────────────
/** Per-model cost shape from models.dev (USD per 1M tokens). */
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

/** Per-adapter fetcher. Returns a normalized `Catalog` regardless of the
 *  source's native shape. The /v1/models endpoints only return model IDs —
 *  no cost or context-window info — so the resulting Catalog entries have
 *  empty pricing/window fields; the user fills those in via the add modal.
 *  The internal timeout abort merges with an optional caller signal. */
export async function fetchCatalog(
  baseUrl: string,
  adapter: 'modelsdev' | 'openai' | 'anthropic' = 'modelsdev',
  signal?: AbortSignal,
): Promise<Catalog> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  const c = signal ? AbortSignal.any([signal, timeout]) : timeout
  if (adapter === 'modelsdev') return (await fetchOnce(baseUrl, c)) as Catalog
  const r = (await fetchOnce(baseUrl, c)) as { data?: Array<{ id: string; display_name?: string }> }
  const rows = (r.data ?? []).filter(m => m.id)
  const models: Record<string, CatalogModel> = {}
  for (const m of rows) models[m.id] = { id: m.id, name: m.display_name ?? m.id }
  const providerId = adapter
  return { [providerId]: { id: providerId, name: providerId, models } }
}

// ── Catalog cache ────────────────────────────────────────────────────
// models.dev's dump is ~5MB; /catalog and the detail route share one entry
// per adapter:baseUrl instead of re-downloading per request. In-memory TTL +
// single-flight (the remote has no mtime, so file-mtime caching doesn't
// apply) — same pattern as the github skill adapter's index cache.
const CATALOG_TTL_MS = 3600_000
const catalogCache = new Map<string, { ts: number; catalog: Catalog }>()
const catalogInflight = new Map<string, Promise<Catalog>>()

/** TTL-cached + single-flight {@link fetchCatalog}. Concurrent callers await
 *  the same in-flight request; a failure is never cached, so the next caller
 *  refetches. */
export async function fetchCatalogCached(
  baseUrl: string,
  adapter: 'modelsdev' | 'openai' | 'anthropic' = 'modelsdev',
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
    /** Input + output modalities, mirrored from models.dev verbatim.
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
 *  models.dev reports. */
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

/** One provider's deep preview row for a catalog source. Presets assemble
 *  from the curated table (no network); catalog adapters pull the provider
 *  node out of the cached dump. Null when the source doesn't know the id. */
export async function catalogDetail(
  src: RegistrySource,
  providerId: string,
  modelId?: string,
): Promise<ProviderDetail | null> {
  if (src.adapter === 'presets') {
    const preset = getPreset(providerId)
    if (!preset) return null
    return {
      providerName: preset.name,
      baseUrl: preset.baseUrl,
      api: preset.api,
      ...(preset.docUrl ? { docsUrl: preset.docUrl } : {}),
      ...(preset.websiteUrl ? { websiteUrl: preset.websiteUrl } : {}),
      ...(preset.icon ? { icon: preset.icon } : {}),
      ...(preset.iconColor ? { iconColor: preset.iconColor } : {}),
      ...(modelId ? { model: { id: modelId, name: modelId } } : {}),
      siblingModels: (CURATED_MODELS[preset.id] ?? []).slice(0, SIBLING_MODEL_CAP).map(id => ({ id, name: id })),
    }
  }
  const catalog = await fetchCatalogCached(
    src.baseUrl,
    (src.adapter ?? 'modelsdev') as 'modelsdev' | 'openai' | 'anthropic',
  )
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
