/**
 * Provider store + models.dev catalog.
 *
 * Two read sources merged at access time:
 *   - `loadConfig().models.providers` (config.json seed, read-only)
 *   - `~/.lucky/providers.json` (user-managed via this service)
 *
 * Accessors (`getEffectiveProviders`, `getEffectiveProvider`,
 * `getEffectiveModelConfig`) merge on every call; the local store is
 * cached and invalidated on file change. Catalog (models.dev) is fetched
 * fresh per request — no cache.
 *
 * Writes go to providers.json only. config.json is never touched here.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, watchFile } from 'fs';
import { join } from 'path';
import { getLuckyDir, loadConfig } from '@/config/index.js';
import { LuckyConfigSchema, ProvidersRecordSchema, type Model, type Provider } from '@/config/schemas.js';
import logger from '@/utils/logger.js';

const log = logger('providers');
const STORE_FILE = join(getLuckyDir(), 'providers.json');
const CATALOG_URL = 'https://models.dev/api.json';
const FETCH_TIMEOUT_MS = 30_000;

/** dsh default-value parity — llm-deepseek `DEFAULT_CONTEXT_WINDOW` /
 *  `DEFAULT_MAX_TOKENS`: what a chat model without an explicit capacity
 *  resolves to (1M context / 256k output cap). One value set for every
 *  consumer; no caller invents its own fallback. */
export const DEFAULT_CONTEXT_WINDOW = 1_000_000;
export const DEFAULT_MAX_TOKENS = 256_000;

/** Capacity for a chat-capable model row missing it (dsh resolves
 *  uncatalogued models the same way). Rows with no text input (tts /
 *  embedding / generators) carry no LLM capacity. */
function fillCapacity(m: Model): Model {
  if (!m.input.includes('text')) return m;
  return {
    ...m,
    contextWindow: m.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: m.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
}

// ── Local store ──────────────────────────────────────────────────────
interface StoreShape {
  providers: Record<string, Provider>;
}

let cache: StoreShape | null = null;
let cachedMtime = 0;
let watcherStarted = false;
type StoreListener = () => void;
const storeListeners = new Set<StoreListener>();

/** Subscribe to providers.json mutations (programmatic writes and file
 * swaps). The callback fires after the cache is invalidated, so a fresh
 * `getEffectiveProviders()` inside it observes the new content. */
export function onStoreChange(cb: StoreListener): () => void {
  storeListeners.add(cb);
  return () => storeListeners.delete(cb);
}

function notifyStoreChange(): void {
  for (const cb of [...storeListeners]) {
    try {
      cb();
    } catch (e: any) {
      log.warn({ err: e?.message ?? String(e) }, 'providers store listener failed');
    }
  }
}

/** Read ~/.lucky/providers.json. Missing file → empty store. Corrupt file
 *  → log + return empty (we do NOT overwrite to avoid clobbering the user's
 *  salvageable content). Hot-reload: re-read on mtime change. */
export function loadLocalStore(): StoreShape {
  if (!existsSync(STORE_FILE)) return { providers: {} };
  let mtime = 0;
  try {
    mtime = statSync(STORE_FILE).mtimeMs;
  } catch {
    /* missing or unreadable */
  }
  if (cache && mtime && mtime === cachedMtime) return cache;
  try {
    const raw = JSON.parse(readFileSync(STORE_FILE, 'utf-8'));
    const parsed: StoreShape = { providers: raw?.providers ?? {} };
    cache = parsed;
    cachedMtime = mtime;
    startWatcher();
    return parsed;
  } catch (e: any) {
    log.warn({ err: e?.message ?? String(e) }, 'providers.json corrupt — using empty store');
    cache = { providers: {} };
    cachedMtime = mtime;
    return cache;
  }
}

/** Force next loadLocalStore() to re-read disk. Called after writes. */
function invalidate(): void {
  cache = null;
  cachedMtime = 0;
}

function startWatcher(): void {
  if (watcherStarted) return;
  if (!existsSync(STORE_FILE)) return;
  watcherStarted = true;
  watchFile(STORE_FILE, { interval: 2000 }, () => {
    invalidate();
    loadLocalStore();
    notifyStoreChange();
  });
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
};

export type ProviderSource = 'seed' | 'local';

export interface EffectiveProvider extends Provider {
  /** "seed" = sourced from config.json, read-only; "local" = from providers.json, editable */
  source: ProviderSource;
}

/** Merged view: config.json seeds + providers.json overrides (latter wins).
 *  Per-provider source flag tells the UI which rows are editable. */
export function getEffectiveProviders(): Record<string, EffectiveProvider> {
  const cfg = loadConfig();
  const seed = cfg.models?.providers ?? {};
  const local = loadLocalStore().providers;
  const out: Record<string, EffectiveProvider> = {};
  for (const [name, p] of Object.entries(seed)) out[name] = { ...p, source: 'seed' };
  for (const [name, localP] of Object.entries(local)) {
    const seedP = out[name];
    if (!seedP) {
      out[name] = { ...localP, source: 'local' };
    } else {
      const seedModelsById = new Map(seedP.models.map((m) => [m.id, m]));
      const mergedModels: Model[] =
        localP.models.length > 0
          ? localP.models.map((m) => (seedModelsById.get(m.id) ? { ...seedModelsById.get(m.id), ...m } : m))
          : seedP.models;
      out[name] = { ...seedP, ...localP, models: mergedModels, source: 'seed' };
    }
  }
  for (const name of Object.keys(out)) {
    out[name] = {
      ...out[name],
      models: out[name].models.map(fillCapacity),
      api: API_ALIASES[out[name].api] ?? out[name].api,
    };
  }
  return out;
}

export function getEffectiveProvider(name: string): EffectiveProvider | undefined {
  return getEffectiveProviders()[name];
}

export function getEffectiveModelConfig(
  modelId: string
): { provider: string; model: Model; source: ProviderSource } | undefined {
  const parts = modelId.split('/');
  const providerKey = parts.length === 2 ? parts[0] : null;
  const modelKey = parts.length === 2 ? parts[1] : modelId;
  const providers = providerKey ? { [providerKey]: getEffectiveProviders()[providerKey] } : getEffectiveProviders();
  for (const [name, p] of Object.entries(providers)) {
    if (!p) continue;
    const m = p.models.find((x) => x.id === modelKey);
    if (m) return { provider: name, model: m, source: p.source };
  }
  return undefined;
}

// ── CRUD ─────────────────────────────────────────────────────────────
function writeStore(store: StoreShape): void {
  const dir = getLuckyDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${STORE_FILE  }.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2));
  if (existsSync(STORE_FILE)) renameSync(STORE_FILE, `${STORE_FILE  }.bak`);
  renameSync(tmp, STORE_FILE);
  invalidate();
  notifyStoreChange();
}

/** Validate a Provider payload against the schema. Returns the parsed
 *  value (with defaults filled) or throws ZodError. */
function parseProvider(name: string, payload: unknown): Provider {
  const wrapped = { [name]: payload };
  const parsed = ProvidersRecordSchema.parse(wrapped);
  return parsed[name];
}

export function addProvider(name: string, payload: unknown): Provider {
  const provider = parseProvider(name, payload);
  const store = loadLocalStore();
  if (store.providers[name]) throw new Error(`Provider "${name}" already exists`);
  store.providers[name] = provider;
  writeStore(store);
  return provider;
}

export function updateProvider(name: string, payload: unknown): Provider {
  const provider = parseProvider(name, payload);
  const store = loadLocalStore();
  store.providers[name] = provider;
  writeStore(store);
  return provider;
}

export function deleteProvider(name: string): void {
  const store = loadLocalStore();
  if (!store.providers[name]) throw new Error(`Provider "${name}" not found in providers.json`);
  delete store.providers[name];
  writeStore(store);
}

// ── Authenticated model probe (lucky init) ───────────────────────────
export type FetchProviderModelsResult =
  { ok: true; models: string[]; resolvedBaseUrl: string } | { ok: false; error: string };

/** Build the auth headers for a provider's `/models` probe. OpenAI-compatible
 *  uses `Authorization: Bearer`; Anthropic Messages uses the slot its
 *  `apiKeyField` names — `Authorization: Bearer` (cc-switch ANTHROPIC_AUTH_TOKEN,
 *  what most relays validate) or `x-api-key` — plus the required
 *  `anthropic-version`; Gemini native uses `x-goog-api-key`. The auth header is
 *  omitted entirely when there's no key — some servers reject a bare value. */
function probeHeaders(
  api: Provider['api'],
  apiKey: string,
  apiKeyField?: Provider['apiKeyField']
): Record<string, string> {
  if (api === 'anthropic') {
    return apiKeyField === 'ANTHROPIC_AUTH_TOKEN' && apiKey
      ? { Authorization: `Bearer ${apiKey}`, 'anthropic-version': '2023-06-01' }
      : { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  }
  if (api === 'gemini_native') {
    return apiKey ? { 'x-goog-api-key': apiKey } : {};
  }
  const h: Record<string, string> = {};
  if (apiKey) h['Authorization'] = `Bearer ${apiKey}`;
  return h;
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
  apiKeyField?: Provider['apiKeyField']
): Promise<FetchProviderModelsResult> {
  const base = baseUrl.replace(/\/+$/, '');
  const candidates = [`${base}/models`];
  if (!/\/v1$/i.test(base)) candidates.push(`${base}/v1/models`);
  const headers = probeHeaders(api, apiKey, apiKeyField);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    let lastErr = 'no endpoint tried';
    for (const url of candidates) {
      try {
        const res = await fetch(url, { signal: ctrl.signal, headers });
        if (!res.ok) {
          lastErr = `${url} → HTTP ${res.status} ${res.statusText}`;
          continue;
        }
        const body = (await res.json()) as any;
        const ids: string[] = Array.isArray(body?.data)
          ? body.data.map((m: any) => m?.id).filter((x: any): x is string => typeof x === 'string')
          : Array.isArray(body?.models)
            ? body.models
                .map((m: any) => (typeof m === 'string' ? m : m?.id))
                .filter((x: any): x is string => typeof x === 'string')
            : [];
        if (ids.length === 0) {
          lastErr = `${url} → empty model list`;
          continue;
        }
        return { ok: true, models: ids, resolvedBaseUrl: url.replace(/\/models$/, '') };
      } catch (e: any) {
        lastErr = `${url} → ${e?.name === 'AbortError' ? 'timed out' : (e?.message ?? String(e))}`;
      }
    }
    return { ok: false, error: lastErr };
  } finally {
    clearTimeout(timer);
  }
}

// ── Catalog (models.dev) ─────────────────────────────────────────────
/** Per-model cost shape from models.dev (USD per 1M tokens). */
interface CatalogCost {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
}
interface CatalogLimit {
  context?: number;
  output?: number;
}
interface CatalogModalities {
  input?: string[];
  output?: string[];
}
interface CatalogModel {
  id: string;
  name?: string;
  cost?: CatalogCost;
  limit?: CatalogLimit;
  modalities?: CatalogModalities;
  tool_call?: boolean;
}
interface CatalogProvider {
  id: string;
  name?: string;
  api?: string;
  env?: string[];
  npm?: string;
  models: Record<string, CatalogModel>;
}
type Catalog = Record<string, CatalogProvider>;

const PROTOCOL_INFER: Record<string, Provider['api']> = {
  anthropic: 'anthropic',
  ollama: 'openai_chat',
  openai: 'openai_chat',
  google: 'gemini_native',
};

function inferProtocol(providerId: string): Provider['api'] {
  return PROTOCOL_INFER[providerId] ?? 'openai_chat';
}

async function fetchOnce(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return res.json();
}

/** Per-adapter fetcher. Returns a normalized `Catalog` regardless of the
 *  source's native shape. The /v1/models endpoints only return model IDs —
 *  no cost or context-window info — so the resulting Catalog entries have
 *  empty pricing/window fields; the user fills those in via the add modal. */
export async function fetchCatalog(
  baseUrl: string,
  adapter: 'modelsdev' | 'openai' | 'anthropic' = 'modelsdev'
): Promise<Catalog> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), FETCH_TIMEOUT_MS);
  try {
    if (adapter === 'modelsdev') return (await fetchOnce(baseUrl, c.signal)) as Catalog;
    const r = (await fetchOnce(baseUrl, c.signal)) as { data?: Array<{ id: string; display_name?: string }> };
    const rows = (r.data ?? []).filter((m) => m.id);
    const models: Record<string, CatalogModel> = {};
    for (const m of rows) models[m.id] = { id: m.id, name: m.display_name ?? m.id };
    const providerId = adapter;
    return { [providerId]: { id: providerId, name: providerId, models } };
  } finally {
    clearTimeout(t);
  }
}

export interface CatalogEntry {
  providerId: string;
  providerName: string;
  model: {
    id: string;
    name: string;
    cost?: Provider['models'][number]['cost'];
    contextWindow?: number;
    maxTokens?: number;
    /** Input + output modalities, mirrored from models.dev verbatim.
     *  Frontend's catalog-search renders these as pills so the user
     *  can see which modalities a hit supports before adding it. */
    input: string[];
    output?: string[];
    toolCall: boolean;
  };
  baseUrl: string;
  api: Provider['api'];
}

/** Convert one (provider, model) catalog entry to a "preview payload"
 *  the add form can pre-fill. Pulls modalities through to the schema
 *  (image/audio/video/etc.) — the universal schema accepts whatever
 *  models.dev reports. */
export function catalogToProvider(
  providerId: string,
  p: CatalogProvider,
  modelId: string
): { providerPayload: Record<string, unknown>; model: Model } | null {
  const m = p.models[modelId];
  if (!m) return null;
  const rawInput = (m.modalities?.input ?? []).filter(
    (s): s is 'text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding' =>
      s === 'text' || s === 'tts' || s === 'image' || s === 'audio' || s === 'video' || s === 'embedding'
  );
  const input = rawInput.length > 0 ? rawInput : ['text'];
  const rawOutput = (m.modalities?.output ?? []).filter(
    (s): s is 'text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding' =>
      s === 'text' || s === 'tts' || s === 'image' || s === 'audio' || s === 'video' || s === 'embedding'
  );
  const model: Model = {
    id: m.id,
    name: m.name ?? m.id,
    input: input as Model['input'],
    effort: true,
    ...(rawOutput.length > 0 ? { output: rawOutput as Model['output'] } : {}),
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
  };
  const providerPayload: Record<string, unknown> = {
    baseUrl: p.api ?? '',
    apiKey: '',
    api: inferProtocol(providerId),
    models: [model],
  };
  return { providerPayload, model };
}

/** Local filter over an already-fetched catalog. */
export function searchCatalog(catalog: Catalog, query: string): CatalogEntry[] {
  const q = query.trim().toLowerCase();
  const out: CatalogEntry[] = [];
  for (const [pid, p] of Object.entries(catalog)) {
    for (const [mid, m] of Object.entries(p.models ?? {})) {
      if (q && !`${pid}/${mid}`.toLowerCase().includes(q) && !(m.name ?? '').toLowerCase().includes(q)) continue;
      const conv = catalogToProvider(pid, p, mid);
      if (!conv) continue;
      out.push({
        providerId: pid,
        providerName: p.name ?? pid,
        baseUrl: conv.providerPayload.baseUrl as string,
        api: conv.providerPayload.api as Provider['api'],
        model: {
          id: conv.model.id,
          name: conv.model.name,
          input: conv.model.input as string[],
          ...(conv.model.output ? { output: conv.model.output as string[] } : {}),
          cost: conv.model.cost,
          contextWindow: conv.model.contextWindow,
          maxTokens: conv.model.maxTokens,
          toolCall: !!m.tool_call,
        },
      });
    }
  }
  return out;
}

// ── Helpers re-exported for callers ──────────────────────────────────
