// Providers API — the effective provider list, catalog browse, and CRUD over
// /api/v1/providers. Thin REST wrappers; the panels own all shaping.
import type { ProviderMeta, UsageScript } from '@lucky/settings'
import type { UsageResult } from '@lucky/api-types'
import type {
  BackendEnvelope,
  ProviderPreview,
  RegistryHit,
  RegistrySource,
} from '@lucky/contracts/types.js'
import { restEnvelope, restGet, restWrite } from './rest'
import { getBackendUrl } from './base'

/** Resolve a backend-relative asset path (the cc-switch icon route) against
 *  the backend origin: a desktop window's document origin is `lucky-app://`,
 *  so a bare `/api/...` path would not reach the backend. */
function assetUrl(base: string, path?: string): string | undefined {
  if (!path) return undefined
  if (/^(?:https?:|data:|blob:)/i.test(path)) return path
  return `${base}${path.startsWith('/') ? '' : '/'}${path}`
}

/** One provider's model row — the fields the panels read. */
export interface ProviderModel {
  id: string
  name: string
  input: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[]
  output?: ('text' | 'tts' | 'image' | 'audio' | 'video' | 'embedding')[]
  contextWindow?: number
  maxTokens?: number
  url?: string
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
}

/** One provider row, merged from the config seed and the local file. */
export interface Provider {
  id: string
  displayName: string
  baseUrl: string
  api: string
  apiKey: string
  icon?: string
  iconColor?: string
  category?: string
  websiteUrl?: string
  meta?: ProviderMeta
  source: 'seed' | 'local' | 'default'
  models: ProviderModel[]
}

/** The provider write body — add and update share it. */
export interface ProviderBody {
  baseUrl: string
  apiKey: string
  api: string
  displayName?: string
  icon?: string
  iconColor?: string
  category?: string
  websiteUrl?: string
  meta?: ProviderMeta
  models: ProviderModel[]
}

/** Effective providers + dsh's current global default model. */
export async function listProviders(): Promise<{ providers: Provider[]; defaultModel: string }> {
  const r = await restGet<{ providers: Provider[]; defaultModel?: string }>('/api/v1/providers')
  return { providers: r?.providers ?? [], defaultModel: r?.defaultModel ?? '' }
}

export async function providerCatalog(
  q: string,
  sourceId?: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<{
  results: {
    providerId: string
    providerName: string
    baseUrl: string
    api: string
    icon?: string
    iconUrl?: string
    iconColor?: string
    category?: string
    websiteUrl?: string
    model: {
      id: string
      name: string
      input: string[]
      output?: string[]
      cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
      contextWindow?: number
      maxTokens?: number
      toolCall: boolean
    }
  }[]
  total?: number
  error?: string
  source?: string
} | null> {
  const params = new URLSearchParams({ q })
  if (sourceId) params.set('source', sourceId)
  if (typeof opts.limit === 'number') params.set('limit', String(opts.limit))
  if (typeof opts.offset === 'number') params.set('offset', String(opts.offset))
  const r = await restGet<{
    results: {
      providerId: string
      providerName: string
      baseUrl: string
      api: string
      icon?: string
      iconUrl?: string
      iconColor?: string
      category?: string
      websiteUrl?: string
      model: {
        id: string
        name: string
        input: string[]
        output?: string[]
        cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
        contextWindow?: number
        maxTokens?: number
        toolCall: boolean
      }
    }[]
    total?: number
    error?: string
    source?: string
  }>(`/api/v1/providers/catalog?${params.toString()}`)
  if (!r) return r
  const base = await getBackendUrl()
  return { ...r, results: r.results.map(row => ({ ...row, iconUrl: assetUrl(base, row.iconUrl) ?? (row.iconUrl ?? undefined) })) }
}

/** Deep preview of one catalog provider (+ optional pinned model). */
export async function providerCatalogDetail(
  providerId: string,
  modelId?: string,
  sourceId?: string,
): Promise<BackendEnvelope<ProviderPreview>> {
  const params = new URLSearchParams({ provider: providerId })
  if (modelId) params.set('model', modelId)
  if (sourceId) params.set('source', sourceId)
  const r = await restEnvelope<{ preview: ProviderPreview }>(`/api/v1/providers/catalog/detail?${params.toString()}`)
  if (!r.ok) return r
  const base = await getBackendUrl()
  const preview = r.data.preview
  return {
    ok: true,
    data: preview.iconUrl ? { ...preview, iconUrl: assetUrl(base, preview.iconUrl) ?? preview.iconUrl } : preview,
  }
}

export async function providerSources(): Promise<RegistrySource[]> {
  const r = await restGet<{ sources: RegistrySource[] }>('/api/v1/providers/sources')
  return r?.sources ?? []
}

export async function searchProviders(q: string): Promise<RegistryHit[]> {
  const r = await restGet<{ results: RegistryHit[] }>(`/api/v1/providers/search?q=${encodeURIComponent(q)}`)
  return r?.results ?? []
}

/** Provider presets — the add dialog's quick-fill table from the plugin
 *  provider sources. A preset's `iconUrl` is resolved against the backend
 *  origin so the image loads from a desktop window's `lucky-app://` document
 *  too. */
export async function providerPresets(): Promise<
  {
    id: string
    name: string
    baseUrl: string
    api: string
    icon?: string
    iconUrl?: string
    iconColor?: string
    category?: string
    websiteUrl?: string
    models: string[]
  }[]
> {
  const r = await restGet<{
    presets: {
      id: string
      name: string
      baseUrl: string
      api: string
      icon?: string
      iconUrl?: string
      iconColor?: string
      category?: string
      websiteUrl?: string
      models: string[]
    }[]
  }>('/api/v1/providers/presets')
  const presets = r?.presets ?? []
  const base = await getBackendUrl()
  return presets.map((p) => {
    const resolved = assetUrl(base, p.iconUrl)
    return resolved === undefined ? p : { ...p, iconUrl: resolved }
  })
}

export function addProvider(name: string, body: ProviderBody) {
  return restWrite<{ ok: true; provider: unknown } | { error: string }>(
    'POST',
    `/api/v1/providers?name=${encodeURIComponent(name)}`,
    body,
  )
}

export function updateProvider(name: string, body: ProviderBody) {
  return restWrite<{ ok: true; provider: unknown } | { error: string }>(
    'PUT',
    `/api/v1/providers/${encodeURIComponent(name)}`,
    body,
  )
}

export function removeProvider(name: string) {
  return restWrite<{ ok: boolean }>('DELETE', `/api/v1/providers/${encodeURIComponent(name)}`)
}

export function setDefaultProvider(name: string, modelId: string) {
  return restWrite<{ ok: boolean; primary: string } | { error: string }>(
    'POST',
    `/api/v1/providers/${encodeURIComponent(name)}/default`,
    { modelId },
  )
}

/** Run a provider's saved usage query. A query the provider answered is a 200
 *  even when `success` is false; only transport failures land in `{ error }`. */
export async function queryProviderUsage(name: string): Promise<{ result: UsageResult } | { error: string }> {
  const env = await restEnvelope<UsageResult>(`/api/v1/providers/${encodeURIComponent(name)}/usage`)
  return env.ok ? { result: env.data } : { error: env.error ?? `HTTP ${env.status}` }
}

export function saveProviderUsage(name: string, body: UsageScript) {
  return restWrite<{ ok: boolean } | { error: string }>(
    'PUT',
    `/api/v1/providers/${encodeURIComponent(name)}/usage`,
    body,
  )
}

export function testProviderUsage(name: string, body: UsageScript) {
  return restWrite<UsageResult | { error: string }>(
    'POST',
    `/api/v1/providers/${encodeURIComponent(name)}/usage/test`,
    body,
  )
}
