import { errorMessage } from '@lucky/util-core/errors.js'
/**
 * Provider store + models.dev catalog — dsh-owned.
 *
 * The durable fact source is the dsh settings section the stock Models page
 * edits (`llm-pi-ai` provider profiles; keys live in the dsh credential
 * store under conventional refs). This module keeps the lucky-shaped store
 * in memory: booted once from the section (or from a first-boot
 * providers.json import, which is then deleted), written through to the
 * section + credential store on every mutation, and bridged back when the
 * Models page edits the section directly.
 *
 * `loadConfig().models.providers` remains a read-only seed merged at access
 * time. Catalog fetches go through `fetchCatalogCached` (TTL + single-flight),
 * so a models.dev refresh is shared rather than re-downloaded per request.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import type { AgentContext } from '@lucky/agent-contract'
import { getPreset, ROUTE_PRESET_ALIAS, CURATED_MODELS } from './presets.js'
import {
  chatRows,
  deriveKeyRef,
  desiredProfile,
  modalityOf,
  type PiAiModelRow,
  type PiAiProfile,
} from './section-profile.js'
import { setStoredCredential } from '@lucky/dsh-core/credentials.js'
import { getLuckyDir } from '@lucky/home-paths'
import { loadConfig } from '@lucky/settings/store.js'
import { ProvidersRecordSchema, type Model, type Provider } from '@lucky/settings'
import type { RegistrySource } from '@lucky/registry'
import logger from '@lucky/util-core/logger.js'

const log = logger('providers')
const STORE_FILE = join(getLuckyDir(), 'providers.json')

/** The rows the pi-ai section cannot carry: every non-chat model (tts / image /
 *  video / audio / embedding), and a provider whose models are ALL non-chat —
 *  the section drops that provider whole. Those rows are lucky's own fact, so
 *  they live in lucky's own file; without it a cold boot rebuilt memory from
 *  the section alone and they were gone with it. */
const SIDE_FILE = join(getLuckyDir(), 'provider-models.json')

/** One provider's rows the section drops, or [] when it drops none. */
function sideRows(provider: Provider): Model[] {
  const chat = new Set(chatRows(provider).map(r => r.id))
  return provider.models.filter(m => !chat.has(m.id))
}

/** The whole sidecar. Unreadable reads as empty — a broken file must not cost
 *  the providers the section still carries. */
function loadSide(): Record<string, Provider> {
  try {
    const raw: unknown = JSON.parse(readFileSync(SIDE_FILE, 'utf-8'))
    return raw !== null && typeof raw === 'object' ? (raw as Record<string, Provider>) : {}
  } catch {
    return {}
  }
}

function saveSide(side: Record<string, Provider>): void {
  try {
    writeFileSync(SIDE_FILE, JSON.stringify(side, null, 2))
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'rows the section cannot carry were not persisted')
  }
}
const FETCH_TIMEOUT_MS = 30_000

// ── Local store (memory; durable state = the dsh settings section) ────
interface StoreShape {
  /** Keyed by provider name; a lookup by a name the store lacks misses. */
  providers: Record<string, Provider | undefined>
}

let store: StoreShape = { providers: {} }
let version = 0
let bridgeReady = false
type StoreListener = () => void
const storeListeners = new Set<StoreListener>()

/** Monotonic mutation counter — cache keys fold it in instead of a file
 *  mtime (providers.json no longer exists). */
export function providersVersion(): number {
  return version
}

/** Subscribe to store mutations (programmatic writes and Models-page
 * bridges). The callback fires after the store changed. */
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
  return store
}

// ── dsh settings bridge (the durable store) ──────────────────────────

/** The shared section whose provider profiles the stock Models page renders. */
const EDITOR_NS = 'llm-pi-ai' as SettingsNamespace

/** pi-ai protocol id → lucky wire protocol, for adopting page-created routes. */
const LUCKY_API: Record<string, string> = {
  'openai-completions': 'openai_chat',
  'openai-responses': 'openai_responses',
  'anthropic-messages': 'anthropic',
}

/** Order-proof equality form of a stored declaration (dict key order in the
 *  section carries no meaning). */
function effortsKey(efforts: PiAiModelRow['reasoningEfforts']): string {
  if (efforts === undefined) return 'none'
  if (efforts === false) return 'false'
  return Object.keys(efforts)
    .sort()
    .map(l => `${l}=${efforts[l] ?? ''}`)
    .join('&')
}

type SectionOp = { op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] }

function profileDict(section: unknown): Record<string, PiAiProfile> {
  return ((section as { providers?: Record<string, unknown> } | undefined)?.providers ?? {}) as Record<
    string,
    PiAiProfile
  >
}

interface DshSettings {
  describe(): Array<{ ns: string; user?: unknown }>
  mutate(ns: string, ops: SectionOp[]): Promise<void>
}
/** Read side of the credential seam — writes go through setStoredCredential. */
interface DshCredentials {
  resolve(ref: unknown): Promise<{ value?: string } | undefined>
}

let dshCtx: AgentContext | null = null

/** dsh's global default model, the one an unbound session's turn uses — the
 *  agent-default-model settings section, read live. Lucky keeps NO copy: this
 *  is the only accessor, so a picker, a health line and a turn can never
 *  disagree about which model is default.
 *
 *  Returns `provider/model` (lucky's id form), or '' while the host boots. */
export function getGlobalDefaultModel(): string {
  const current = (dshCtx as { agentDefaultModel?: { currentSelection(): { provider: string; model: string } } } | null)
    ?.agentDefaultModel?.currentSelection()
  return current?.provider && current.model ? `${current.provider}/${current.model}` : ''
}

/** Move the global default to `provider/model` through dsh's OWN method
 *  (`agentDefaultModel.saveSelection`) — the same call dsh's model picker
 *  makes. Nothing is written lucky-side; there is nothing to keep in step. */
export async function setGlobalDefaultModel(modelId: string): Promise<string> {
  // First slash: a catalog model id may contain slashes, a provider id never does.
  const idx = modelId.indexOf('/')
  const provider = idx === -1 ? '' : modelId.slice(0, idx)
  const model = idx === -1 ? modelId : modelId.slice(idx + 1)
  const target = (dshCtx as { agentDefaultModel?: { saveSelection(s: unknown): Promise<void> } } | null)
    ?.agentDefaultModel
  if (!provider || !model || !target) throw new Error('global default model unavailable — dsh host not ready')
  await target.saveSelection({ provider, model })
  return modelId
}

function settingsOf(ctx: AgentContext): DshSettings {
  return (ctx as unknown as { settings: DshSettings }).settings
}
function credentialsOf(ctx: AgentContext): DshCredentials {
  return (ctx as unknown as { credentials: DshCredentials }).credentials
}

/** Store one provider key in the host credential store. A write that keeps
 *  failing leaves the provider keyless — the Models page reports the key state
 *  it can read, so nothing else here has to carry the failure. */
async function mirrorCredential(ctx: AgentContext, ref: string, value: string): Promise<void> {
  try {
    await setStoredCredential(ctx, ref, value)
  } catch (e) {
    log.warn({ err: errorMessage(e), ref }, 'credential write failed')
  }
}

/** Project one provider's profile + key into the section/credential store. */
async function persistProvider(ctx: AgentContext, key: string, provider: Provider): Promise<void> {
  const desired = desiredProfile(key, provider)
  // Key first, section second: writing the section is what wakes the
  // settings/document-updated handler, and the adopt it runs resolves the
  // credential by ref. Persisting the other way round races it — the adopt
  // reads an empty credential for a provider that is already stored.
  await mirrorCredential(ctx, deriveKeyRef(key), provider.apiKey || 'unused')
  const ops: SectionOp[] = [
    desired ? { op: 'set', path: ['providers', key], value: desired } : { op: 'unset', path: ['providers', key] },
  ]
  try {
    await settingsOf(ctx).mutate(EDITOR_NS, ops)
  } catch (e) {
    log.warn({ err: errorMessage(e), key }, 'section write rejected')
  }
  // The sidecar follows the same write: a provider the section carries keeps
  // only its non-chat rows there, one it drops outright keeps its whole row
  // (the credential stays in the credential store, never in this file).
  const side = loadSide()
  const rows = sideRows(provider)
  // A custom icon is a provider-level field the section profile never carries,
  // so the sidecar keeps the row alive even when it holds no non-chat models.
  const keepsOwnRow = rows.length > 0 || Boolean(provider.icon) || Boolean(provider.iconColor)
  if (!keepsOwnRow && desired) Reflect.deleteProperty(side, key)
  else side[key] = { ...provider, apiKey: '', models: rows.length > 0 ? rows : provider.models }
  saveSide(side)
}

/** Adopt one section profile into memory (Models-page edit or boot load). */
async function adoptProfile(ctx: AgentContext, key: string, profile: PiAiProfile): Promise<void> {
  const ref = deriveKeyRef(key)
  let apiKey = ''
  if (profile.apiKeyEnv) {
    try {
      apiKey = (await credentialsOf(ctx).resolve(credentialRef(profile.apiKeyEnv)))?.value ?? ''
    } catch {
      /* unreadable ref — keyless until the page stores one */
    }
  }
  // One row per model, its lucky-side facts read back from the section row that
  // carried them. `prev` stays under it for the provider-level fields the
  // projection never writes (icon/category/websiteUrl) and for section rows
  // written before the model rows carried their own.
  const prev = store.providers[key]
  const seen = new Set<string>()
  const models: Model[] = (profile.models ?? []).map((row) => {
    seen.add(row.id)
    const model: Model = {
      ...prev?.models.find(m => m.id === row.id),
      id: row.id,
      name: row.name ?? row.id,
      input: modalityOf(row),
    }
    if (typeof row.contextWindow === 'number') model.contextWindow = row.contextWindow
    if (typeof row.maxTokens === 'number') model.maxTokens = row.maxTokens
    if (Array.isArray(row.output)) model.output = row.output
    if (row.cost) model.cost = row.cost
    if (typeof row.url === 'string') model.url = row.url
    // Round-trip the effort declaration: a declared dict (or `false`) maps
    // back onto the schema's `effort` flag so re-projection is stable.
    if (row.reasoningEfforts !== undefined) model.effort = row.reasoningEfforts !== false
    return model
  })
  // Rows the projection drops outright (non-chat: tts / image / video /
  // embedding never reach the pi-ai section) exist only here.
  models.push(...(prev?.models ?? []).filter(m => !seen.has(m.id)))
  const next = {
    ...prev,
    baseUrl: profile.baseURL ?? '',
    apiKey,
    api: LUCKY_API[profile.api ?? ''] ?? 'openai_chat',
    models,
  } as Provider
  if (profile.displayName) next.displayName = profile.displayName
  else delete next.displayName
  store.providers[key] = next
  // Keyless local providers (ollama / LM Studio): the pi-ai adapter requires
  // a NON-EMPTY key at call time — seed the placeholder under the same ref.
  // Only for a profile that names no credential ref at all: a declared ref
  // that failed to resolve is a read miss, and writing the placeholder over
  // it would destroy the stored key.
  if (!profile.apiKeyEnv) await mirrorCredential(ctx, ref, 'unused')
}

/** Boot the bridge: one-time providers.json import (file deleted after), or
 *  load the section into memory, then follow Models-page edits. Throws when
 *  the dsh host is unavailable — the host is the only runtime form. */
export async function initProvidersBridge(getCtx: () => Promise<AgentContext>): Promise<void> {
  const ctx = await getCtx()
  dshCtx = ctx
  bridgeReady = true
  const settings = settingsOf(ctx)
  const current = profileDict(settings.describe().find(d => d.ns === EDITOR_NS)?.user)
  if (existsSync(STORE_FILE)) {
    // One-time migration: import, project, then remove the file — no
    // fallback read path remains after this.
    try {
      const raw = JSON.parse(readFileSync(STORE_FILE, 'utf-8')) as { providers?: Record<string, Provider> }
      store = { providers: raw.providers ?? {} }
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'providers.json unreadable — importing nothing')
    }
    for (const [key, provider] of Object.entries(store.providers)) {
      if (!provider) continue
      await persistProvider(ctx, key, provider)
    }
    try {
      rmSync(STORE_FILE, { force: true })
      rmSync(`${STORE_FILE}.bak`, { force: true })
    } catch {
      /* best-effort removal */
    }
    log.info(
      { imported: Object.keys(store.providers).length },
      'providers.json imported into dsh settings and deleted',
    )
  } else {
    // Seed the sidecar first: the adopt below merges its rows onto whatever
    // the section carries, and a provider the section dropped whole survives
    // on the sidecar alone (its key resolved by the same ref the section uses).
    for (const [key, row] of Object.entries(loadSide())) {
      let apiKey = ''
      try {
        apiKey = (await credentialsOf(ctx).resolve(credentialRef(deriveKeyRef(key))))?.value ?? ''
      } catch {
        /* unreadable ref — keyless until the page stores one */
      }
      store.providers[key] = { ...row, apiKey }
    }
    for (const [key, profile] of Object.entries(current)) {
      await adoptProfile(ctx, key, profile)
    }
    // One-time projection heal: section rows whose effort declaration no
    // longer matches the projection — missing (written before the declaration
    // shipped) or stale (written when every chat model claimed the dict,
    // e.g. a local ollama endpoint) — are rewritten so the declared
    // vocabulary names only what dispatch may send. Correct rows are left
    // untouched.
    for (const [key, provider] of Object.entries(store.providers)) {
      if (!provider) continue
      const desired = desiredProfile(key, provider)
      if (!desired) continue
      const existingRows = new Map((current[key]?.models ?? []).map(m => [m.id, m]))
      const stale = desired.models?.some(
        m => effortsKey(m.reasoningEfforts) !== effortsKey(existingRows.get(m.id)?.reasoningEfforts),
      )
      if (stale) await persistProvider(ctx, key, provider)
    }
  }
  ctx.on('settings/document-updated', (ns: SettingsNamespace) => {
    if (ns !== EDITOR_NS) return
    void (async () => {
      // The event carries no values — re-read the section it names, then run
      // the same diff against the store.
      const now = profileDict(settingsOf(ctx).describe().find(d => d.ns === EDITOR_NS)?.user)
      for (const key of Object.keys(store.providers)) {
        if (key in now) continue
        Reflect.deleteProperty(store.providers, key)
        notifyStoreChange()
      }
      for (const [key, profile] of Object.entries(now)) {
        const existing = store.providers[key]
        const desired = existing ? desiredProfile(key, existing) : undefined
        if (existing && desired && JSON.stringify(desired) === JSON.stringify(profile)) continue
        await adoptProfile(ctx, key, profile)
        notifyStoreChange()
      }
    })().catch((e: unknown) => { log.warn({ err: errorMessage(e) }, 'models-page bridge failed') })
  })
  // Adapter-shipped routes ride along as read-only rows — refreshed at boot,
  // when the provider registry moves, and when a non-editor settings section
  // (e.g. the direct adapter's own) changes a route's facts.
  void refreshDshDefaults(ctx)
  ctx.on('llm/adapters-updated', () => void refreshDshDefaults(ctx))
  ctx.on('settings/document-updated', (ns: SettingsNamespace) => {
    if (ns !== EDITOR_NS) void refreshDshDefaults(ctx)
  })
  // A credential write is how a DeepSeek-account sign-in lands; dsh's own
  // Models page and model-selection service refresh their catalogs on this
  // same event, and the account route's models exist only once it is stored.
  ctx.on('credentials/record-updated', () => void refreshDshDefaults(ctx))
}
void bridgeReady

// ── dsh adapter-shipped routes (read-only rows in the merged view) ───

/** Registered host routes the store doesn't own (llm-deepseek's
 *  `deepseek-official`, for one), projected as read-only provider rows so the
 *  list surfaces the default provider the embedded dsh host serves. A
 *  snapshot, not a live read: the merged view is synchronous for every
 *  consumer, so the registry is read at bridge init and on registry/settings
 *  events only. */
let dshDefaults: Record<string, EffectiveProvider> = {}

/** Rebuild the shipped-route snapshot. Everything stateful is a read-through
 *  of the host's own seams — registered routes + advisory catalog from the llm
 *  registry, the route's profile (endpoint / display-name override) from the
 *  settings section its configurable-provider entry addresses (the same join
 *  the dsh Models page makes), and the key from the credential store. Only
 *  presentation (art, homepage, category) falls back to the curated preset,
 *  which no dsh seam carries. A changed snapshot bumps the store version so
 *  API caches re-render. */
async function refreshDshDefaults(ctx: AgentContext): Promise<void> {
  try {
    const llm = (
      ctx as unknown as {
        llm?: {
          listProviders(): Array<{ id: string; name: string }>
          listConfigurableProviders(): Array<{
            provider: string
            displayName?: string
            settingsNs: string
            settingsPath?: readonly string[]
          }>
          listModels(provider: string): Promise<Array<{ id: string; name?: string; inputModalities?: string[] }>>
        }
      }
    ).llm
    if (!llm) return
    const sections = new Map(
      settingsOf(ctx)
        .describe()
        .map(d => [d.ns, d.user]),
    )
    const dir = new Map(llm.listConfigurableProviders().map(e => [e.provider, e]))
    const rows: Record<string, EffectiveProvider> = {}
    for (const route of llm.listProviders()) {
      if (store.providers[route.id]) continue
      const entry = dir.get(route.id)
      // The section profile this route's directory entry addresses (path walk
      // per the entry's settingsPath; whole section when empty).
      let profile: unknown = sections.get(entry?.settingsNs ?? '')
      for (const seg of entry?.settingsPath ?? []) {
        profile = (profile as Record<string, unknown> | undefined)?.[seg]
      }
      const p = (profile ?? {}) as { baseURL?: unknown; displayName?: unknown }
      const preset = getPreset(ROUTE_PRESET_ALIAS[route.id] ?? route.id)
      let apiKey = ''
      if (preset?.keyEnvVar) {
        try {
          apiKey = (await credentialsOf(ctx).resolve(credentialRef(preset.keyEnvVar)))?.value ?? ''
        } catch {
          /* unreadable ref — keyless row until the host stores one */
        }
      }
      const models: Model[] = (await llm.listModels(route.id)).map(m => ({
        id: m.id,
        name: m.name ?? m.id,
        input: modalityOf({ input: m.inputModalities }),
      }))
      rows[route.id] = {
        baseUrl: typeof p.baseURL === 'string' && p.baseURL ? p.baseURL : (preset?.baseUrl ?? ''),
        apiKey,
        api: preset?.api ?? 'openai_chat',
        displayName:
          typeof p.displayName === 'string' && p.displayName ? p.displayName : (entry?.displayName ?? route.name),
        ...(preset ? { icon: preset.icon, iconColor: preset.iconColor } : {}),
        ...(preset?.category ? { category: preset.category } : {}),
        ...(preset?.websiteUrl ? { websiteUrl: preset.websiteUrl } : {}),
        models,
        source: 'default',
      } as EffectiveProvider
    }
    const next = JSON.stringify(rows)
    if (next === JSON.stringify(dshDefaults)) return
    dshDefaults = rows
    notifyStoreChange()
  } catch (e) {
    log.debug({ err: errorMessage(e) }, 'dsh default providers unavailable')
  }
}

// ── Effective (merged) accessors ─────────────────────────────────────

/** Legacy wire-protocol spellings → the cc-switch `ClaudeApiFormat` vocabulary
 *  (anthropic / openai_chat / openai_responses / gemini_native) the store now
 *  speaks. Normalized at the merged-view choke point so every consumer (LLM
 *  factory, probes, pi-ai projection, API routes) sees one vocabulary while
 *  pre-migration data on disk keeps working. */
const API_ALIASES: Record<string, string> = {
  'anthropic-messages': 'anthropic',
  openai: 'openai_chat',
  ollama: 'openai_chat',
}

export type ProviderSource = 'seed' | 'local' | 'default'

export interface EffectiveProvider extends Provider {
  /** "seed" = sourced from config.json, read-only; "local" = from the in-memory
   *  provider store (dsh settings bridge), editable; "default" = a dsh
   *  adapter-shipped route, read-only and backed by no store row */
  source: ProviderSource
}

/** Merged view: config.json seeds + in-memory store overrides (latter wins),
 *  plus the host's adapter-shipped routes as read-only rows. Per-provider
 *  source flag tells the UI which rows are editable. */
export function getEffectiveProviders(): Record<string, EffectiveProvider> {
  const cfg = loadConfig()
  const seed = cfg.models.providers
  const local = store.providers
  const out: Record<string, EffectiveProvider> = {}
  for (const [name, p] of Object.entries(seed)) out[name] = { ...p, source: 'seed' }
  for (const [name, localP] of Object.entries(local)) {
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
  // Adapter-shipped host routes ride along as read-only rows. They exist in
  // no store, so a seed/local row of the same id shadows them and nothing
  // can write them back out.
  for (const [id, d] of Object.entries(dshDefaults)) {
    if (!(id in out)) out[id] = d
  }
  for (const name of Object.keys(out)) {
    // Brand fallback: rows that reach the merged view without art (the dsh
    // settings bridge carries no icon fields) still render with the curated
    // provider preset art.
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

// ── CRUD (memory write-through; the section is the durable store) ────
/** Validate a Provider payload against the schema. Returns the parsed
 *  value (with defaults filled) or throws ZodError. */
function parseProvider(name: string, payload: unknown): Provider {
  const wrapped = { [name]: payload }
  const parsed = ProvidersRecordSchema.parse(wrapped)
  return parsed[name]
}

function commitProvider(name: string, provider: Provider): Provider {
  store.providers[name] = provider
  notifyStoreChange()
  if (dshCtx) void persistProvider(dshCtx, name, provider)
  return provider
}

export function addProvider(name: string, payload: unknown): Provider {
  const provider = parseProvider(name, payload)
  if (store.providers[name]) throw new Error(`Provider "${name}" already exists`)
  return commitProvider(name, provider)
}

export function updateProvider(name: string, payload: unknown): Provider {
  const provider = parseProvider(name, payload)
  return commitProvider(name, provider)
}

export function deleteProvider(name: string): void {
  if (!store.providers[name]) throw new Error(`Provider "${name}" not found`)
  Reflect.deleteProperty(store.providers, name)
  const side = loadSide()
  Reflect.deleteProperty(side, name)
  saveSide(side)
  notifyStoreChange()
  if (dshCtx) void persistProvider(dshCtx, name, { baseUrl: '', apiKey: '', api: 'openai_chat', models: [] })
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
