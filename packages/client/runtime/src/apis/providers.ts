// Providers API — the effective provider list, catalog browse, and CRUD
// straight over dsh's Remote gateway (the providers service on the host tree).
import type { ProviderMeta, UsageScript } from '@lucky/settings'
import { t } from '@lucky/client-runtime/locales.js'
import type { UsageResult } from '@lucky/api-types'
import type {
  BackendEnvelope,
  ProviderFormConfig,
  ProviderIconOption,
  ProviderPreview,
  ProviderUsageConfig,
  RegistryHit,
  RegistrySource,
} from '@lucky/contracts/types.js'

export type { ProviderIconOption }
import { invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'
import { getBackendUrl } from '@lucky/client-runtime/apis/base.js'

/** Resolve a backend-relative asset path (the cc-switch icon route) against
 *  the backend origin: a desktop window's document origin is `lucky-app://`,
 *  so a bare `/media/...` path would not reach the backend. */
function assetUrl(base: string, path?: string): string | undefined {
  if (!path) return undefined
  if (path.charCodeAt(0) === 47) return `${base}${path}`
  if (/^(?:https?:|data:|blob:)/i.test(path)) return path
  return `${base}/${path}`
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
  reasoningEfforts?: false | Record<string, string | null>
}

/** One provider row, from the connected agent's provider seam. */
export interface Provider {
  id: string
  displayName: string
  baseUrl: string
  api: string
  apiKey: string
  icon?: string
  /** Backend-relative (or custom) icon URL resolved from the local source. */
  iconUrl?: string
  iconColor?: string
  category?: string
  websiteUrl?: string
  meta?: ProviderMeta
  source: 'local' | 'default'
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
  const r = await invokeOrNull<{ providers: Provider[]; defaultModel?: string }>('providers.listProviders')
  const base = await getBackendUrl()
  return {
    providers: (r?.providers ?? []).map((provider) => {
      const iconUrl = assetUrl(base, provider.iconUrl) ?? provider.iconUrl
      return iconUrl === provider.iconUrl ? provider : { ...provider, iconUrl }
    }),
    defaultModel: r?.defaultModel ?? '',
  }
}

/** Icons offered by provider sources (local cc-switch extraction), with their
 *  backend-served icon URLs resolved to this window's origin. */
export async function providerIcons(): Promise<ProviderIconOption[]> {
  const r = await invokeOrNull<{ icons: ProviderIconOption[] }>('providers.providerIcons')
  const base = await getBackendUrl()
  return (r?.icons ?? []).map((icon) => {
    const iconUrl = assetUrl(base, icon.iconUrl) ?? icon.iconUrl
    return iconUrl === icon.iconUrl ? icon : { ...icon, iconUrl }
  })
}

/** One model the engine's own discovery returned for a draft provider. */
export interface DiscoveredModel {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  inputModalities?: string[]
}

export interface DiscoverProviderModelsRequest {
  provider?: string
  baseURL?: string
  api?: string
  apiKey?: string
}

/** Ask the engine to interrogate a draft provider endpoint (or its installed
 *  catalog) for the models it serves. Nothing about the draft is saved. */
export function discoverProviderModels(body: DiscoverProviderModelsRequest) {
  return invokeEnvelope<{ models: DiscoveredModel[] }>('providers.discoverProviderModels', { ...body })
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
  const r = await invokeOrNull<{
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
  }>('providers.providerCatalog', { q, source: sourceId, limit: opts.limit, offset: opts.offset })
  if (!r) return r
  const base = await getBackendUrl()
  return {
    ...r,
    results: r.results.map((row) => {
      const iconUrl = assetUrl(base, row.iconUrl) ?? row.iconUrl
      return iconUrl === row.iconUrl ? row : { ...row, iconUrl }
    }),
  }
}

/** Deep preview of one catalog provider (+ optional pinned model). */
export async function providerCatalogDetail(
  providerId: string,
  modelId?: string,
  sourceId?: string,
): Promise<BackendEnvelope<ProviderPreview>> {
  const r = await invokeEnvelope<{ preview: ProviderPreview }>('providers.catalogDetail', {
    provider: providerId,
    model: modelId,
    source: sourceId,
  })
  if (!r.ok) return r
  const base = await getBackendUrl()
  const preview = r.data.preview
  const iconUrl = preview.iconUrl === undefined ? undefined : assetUrl(base, preview.iconUrl) ?? preview.iconUrl
  return {
    ok: true,
    data: iconUrl === preview.iconUrl ? preview : { ...preview, iconUrl },
  }
}

export async function providerSources(): Promise<RegistrySource[]> {
  const r = await invokeOrNull<{ sources: RegistrySource[] }>('providers.providerSources')
  return r?.sources ?? []
}

export async function searchProviders(q: string): Promise<RegistryHit[]> {
  const r = await invokeOrNull<{ results: RegistryHit[] }>('providers.searchProviders', { q })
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
  const r = await invokeOrNull<{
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
  }>('providers.providerPresets')
  const presets = r?.presets ?? []
  const base = await getBackendUrl()
  return presets.map((p) => {
    const resolved = assetUrl(base, p.iconUrl)
    return resolved === undefined || resolved === p.iconUrl ? p : { ...p, iconUrl: resolved }
  })
}

export function addProvider(name: string, body: ProviderBody) {
  return invokeEnvelope<{ ok: true; provider: unknown } | { error: string }>('providers.addProvider', {
    name,
    provider: body,
  })
}

export function updateProvider(name: string, body: ProviderBody) {
  return invokeEnvelope<{ ok: true; provider: unknown } | { error: string }>('providers.updateProvider', {
    name,
    provider: body,
  })
}

export function removeProvider(name: string) {
  return invokeEnvelope<{ ok: boolean }>('providers.removeProvider', { name })
}

export function setDefaultProvider(name: string, modelId: string) {
  return invokeEnvelope<{ ok: boolean; primary: string } | { error: string }>('providers.setDefaultProvider', {
    name,
    modelId,
  })
}

/** Run a provider's saved usage query. A query the provider answered is a 200
 *  even when `success` is false; only transport failures land in `{ error }`. */
export async function queryProviderUsage(name: string): Promise<{ result: UsageResult } | { error: string }> {
  const env = await invokeEnvelope<UsageResult>('providers.providerUsage', { name })
  return env.ok ? { result: env.data } : { error: env.error ?? t('error.remoteCall') }
}

export function saveProviderUsage(name: string, body: UsageScript) {
  return invokeEnvelope<{ ok: boolean } | { error: string }>('providers.saveProviderUsage', { name, script: body })
}

export function testProviderUsage(name: string, body: UsageScript) {
  return invokeEnvelope<UsageResult | { error: string }>('providers.testProviderUsage', { name, script: body })
}

/** Usage-query templates, detector tables and display strings extracted from
 *  the provider source; null when no source supplies them. */
export async function providerUsageConfig(): Promise<ProviderUsageConfig | null> {
  return await invokeOrNull<ProviderUsageConfig>('providers.providerUsageConfig')
}

/** Add-provider form vocabulary (wire formats, vendor categories, auth slots)
 *  and display labels extracted by the provider source; null when no source
 *  supplies them. */
export async function providerFormConfig(): Promise<ProviderFormConfig | null> {
  return await invokeOrNull<ProviderFormConfig>('providers.providerFormConfig')
}
