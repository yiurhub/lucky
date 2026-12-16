import { errorMessage } from '@lucky/util-core/errors.js'
// Providers — CRUD over the dsh settings provider store + provider catalog browse.

import { Hono } from 'hono'
import { z } from 'zod'
import { isAgentRuntimeReady } from '@lucky/agent-runtime'
import {
  addProvider,
  catalogDetail,
  deleteProvider,
  discoverProviderModels,
  fetchCatalogCached,
  getEffectiveProvider,
  getEffectiveProviders,
  getGlobalDefaultModel,
  searchCatalog,
  setGlobalDefaultModel,
  updateProvider,
} from '@lucky/providers'
import { codingPlanUsageFor } from '@lucky/providers/coding-plan.js'
import { queryProviderUsage } from '@lucky/providers/usage-query.js'
import type { ProviderPresetItem } from '@lucky/providers/presets.js'
import {
  effectiveSources,
  getRegistryAdapter,
  registeredRegistryAdapters,
  type ProviderDetailRow,
  type RegistryAdapterRegistration,
} from '@lucky/registry'
import {
  PROVIDER_API_KEY_FIELDS,
  PROVIDER_CATEGORIES,
  ProviderMetaSchema,
  REASONING_EFFORT_LEVELS,
  UsageScriptSchema,
} from '@lucky/settings'
import type { UsageScript } from '@lucky/settings'
import { loadConfig, reloadConfig, writeConfig } from '@lucky/settings/store.js'
import { dispatch, EVENTS } from '@lucky/events'

const app = new Hono()

/** Coding-plan usage configs live in config.json, never on the provider row:
 *  the dsh settings section that durably holds profiles drops any key its
 *  schema does not declare, so a lucky-only extension would not survive. */
function writeUsageConfig(name: string, config: UsageScript | undefined): void {
  const cfg = loadConfig()
  const usage = { ...(cfg.providerUsage ?? {}) }
  if (config) usage[name] = config
  else Reflect.deleteProperty(usage, name)
  cfg.providerUsage = usage
  writeConfig(cfg)
  reloadConfig()
}

/** Contextual URL for a plugin-served provider icon (route below). */
function iconUrl(adapterId: string, slug: string): string {
  return `/api/v1/providers/presets/icon/${encodeURIComponent(adapterId)}/${encodeURIComponent(slug)}`
}

/** The provider presets every registered provider source currently serves
 *  from its local source (cc-switch reads the installed app). */
async function localProviderPresets(): Promise<Map<string, ProviderPresetItem>> {
  const out = new Map<string, ProviderPresetItem>()
  for (const [, reg] of registeredRegistryAdapters()) {
    if (reg.meta.kind !== 'provider' || reg.presets === undefined) continue
    try {
      for (const preset of await reg.presets()) if (!out.has(preset.id)) out.set(preset.id, preset)
    } catch {
      /* one source failing does not blank the others */
    }
  }
  return out
}

/** Resolve an icon slug through the provider adapters' extracted icon hooks;
 *  custom image sources stay their own URL. */
function resolvedIconUrl(icon: string | undefined): string | undefined {
  if (!icon) return undefined
  if (/^(?:https?:\/\/|data:|blob:|\/api\/)/i.test(icon)) return icon
  for (const [adapterId, reg] of registeredRegistryAdapters()) {
    if (reg.meta.kind !== 'provider' || reg.icon === undefined) continue
    try {
      if (reg.icon(icon) !== null) return iconUrl(adapterId, icon)
    } catch {
      /* treat an unreadable icon source as missing */
    }
  }
  return undefined
}

app.get('/', async (c) => {
  const cfg = loadConfig()
  const usageConfigs = (cfg.providerUsage ?? {}) as Record<string, UsageScript | undefined>
  const localPresets = await localProviderPresets()
  const providers = Object.entries(getEffectiveProviders()).map(([name, p]) => {
    const preset = localPresets.get(name) ?? localPresets.get(name.split('-')[0] ?? '')
    const icon = p.icon ?? preset?.icon
    const iconColor = p.iconColor ?? preset?.iconColor
    const category = p.category ?? preset?.category
    const websiteUrl = p.websiteUrl ?? preset?.websiteUrl
    const iconSrc = resolvedIconUrl(icon)
    return {
      id: name,
      displayName: p.displayName ?? name,
      baseUrl: p.baseUrl,
      api: p.api,
      apiKey: p.apiKey,
      icon,
      iconColor,
      ...(iconSrc ? { iconUrl: iconSrc } : {}),
      category,
      apiKeyField: p.apiKeyField,
      providerType: p.providerType,
      websiteUrl,
      // Carries the coding-plan usage config — the row renders its quota from
      // this, and the edit form seeds from it.
      meta: usageConfigs[name] ? { usage_script: usageConfigs[name] } : undefined,
      source: p.source,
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
  // Surface the live default so the list can badge the card that currently
  // holds it. It IS dsh's global default (`ctx.agentDefaultModel`) — there is
  // no lucky-side one; a session's bound model is a different thing and never
  // moves it.
  return c.json({ providers, defaultModel: getGlobalDefaultModel() })
})

/** A preset row with its source's icon URL attached when the adapter serves
 *  icons and the row names an icon slug. */
function decoratePreset(adapterId: string, adapter: RegistryAdapterRegistration, preset: ProviderPresetItem): ProviderPresetItem {
  if (preset.iconUrl !== undefined || preset.icon === undefined || adapter.icon === undefined) return preset
  return { ...preset, iconUrl: iconUrl(adapterId, preset.icon) }
}

// ponytail: every page re-runs the registry hook filter; built-in /v1/models
// sources ride fetchCatalogCached's TTL, plugin sources answer in-process.
const CATALOG_PAGE = 60
app.get('/catalog', async (c) => {
  const q = c.req.query('q') ?? ''
  const sourceId = c.req.query('source') ?? ''
  const offset = Math.max(0, Number.parseInt(c.req.query('offset') ?? '0', 10) || 0)
  const limit = Math.max(
    1,
    Math.min(200, Number.parseInt(c.req.query('limit') ?? String(CATALOG_PAGE), 10) || CATALOG_PAGE),
  )
  const sources = await effectiveSources('provider')

  // Unified search across all enabled provider sources
  const allResults: Array<{
    providerId: string
    providerName: string
    model: { id: string; name: string; input: string[]; toolCall?: boolean }
    baseUrl: string
    api: string
    source: string
    icon?: string
    iconUrl?: string
    iconColor?: string
    category?: string
    websiteUrl?: string
  }> = []

  for (const src of sources) {
    const adapterId = src.adapter ?? ''
    const reg = adapterId === '' ? undefined : getRegistryAdapter(adapterId)
    try {
      if (reg?.catalog !== undefined) {
        // Plugin-registered provider source: its catalog hook owns the rows.
        const rows = await reg.catalog(src, q)
        for (const row of rows) {
          allResults.push({
            ...row,
            source: src.id,
            ...(row.iconUrl === undefined && row.icon !== undefined && reg.icon !== undefined
              ? { iconUrl: iconUrl(adapterId, row.icon) }
              : {}),
          })
        }
      } else if (adapterId === 'openai' || adapterId === 'anthropic') {
        // Built-in /v1/models sources — TTL-cached single-flight fetch.
        const catalog = await fetchCatalogCached(src.baseUrl, adapterId === 'openai' ? 'openai' : 'anthropic')
        const filtered = searchCatalog(catalog, q)
        for (const e of filtered) {
          allResults.push({ ...e, source: src.id })
        }
      }
    } catch {
      /* per-source failures are non-fatal */
    }
  }

  // Filter by specific source if requested
  const filtered = sourceId ? allResults.filter(r => r.source === sourceId) : allResults
  return c.json({ results: filtered.slice(offset, offset + limit), total: filtered.length })
})

/** One provider (+ optional pinned model) deep preview — the hub detail
 *  view's data. `source` resolves through the provider sources; missing
 *  picks the first enabled source. A plugin adapter's `detail` hook wins;
 *  the built-in `/v1/models` adapters fall back to `catalogDetail`. */
app.get('/catalog/detail', async (c) => {
  const providerId = c.req.query('provider') ?? ''
  if (!providerId) return c.json({ error: 'Missing ?provider= query param' }, 400)
  const modelId = c.req.query('model') || undefined
  const sourceId = c.req.query('source') || undefined
  const sources = await effectiveSources('provider')
  const src = (sourceId ? sources.find(s => s.id === sourceId) : undefined) ?? sources.at(0)
  if (!src) return c.json({ error: 'No provider source available' }, 404)
  const adapterId = src.adapter ?? ''
  const reg = adapterId === '' ? undefined : getRegistryAdapter(adapterId)
  try {
    const detail: ProviderDetailRow | import('@lucky/providers').ProviderDetail | null =
      reg?.detail !== undefined
        ? await reg.detail(src, providerId, modelId)
        : await catalogDetail(src, providerId, modelId)
    if (!detail) return c.json({ error: 'Not found' }, 404)
    const decorated = detail.iconUrl === undefined && detail.icon !== undefined && reg?.icon !== undefined
      ? { ...detail, iconUrl: iconUrl(adapterId, detail.icon) }
      : detail
    return c.json({ preview: { kind: 'provider', providerId, ...decorated } })
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 502)
  }
})

app.get('/sources', async (c) => {
  return c.json({ sources: await effectiveSources('provider') })
})

/** Unified provider search — fans out across all enabled provider sources
 *  through their plugin-registered adapters, same pattern as /skills/search
 *  and /mcp/search. */
app.get('/search', async (c) => {
  const q = c.req.query('q') ?? ''
  if (q.trim().length < 2) return c.json({ results: [] })
  const { search } = await import('@lucky/registry')
  const { results, errors } = await search('provider', q)
  return c.json({ results, error: errors.length ? errors.join('; ') : undefined })
})

/** Provider presets — quick-fill rows for the add-provider dialog, aggregated
 *  from every plugin-registered provider adapter with a `presets` hook. Lucky
 *  core ships no preset table of its own. */
app.get('/presets', async (c) => {
  const presets: ProviderPresetItem[] = []
  for (const [id, reg] of registeredRegistryAdapters()) {
    if (reg.meta.kind !== 'provider' || reg.presets === undefined) continue
    try {
      for (const preset of await reg.presets()) presets.push(decoratePreset(id, reg, preset))
    } catch {
      /* a failing plugin source must not take the dialog down */
    }
  }
  return c.json({ presets })
})

/** Icons offered by every provider source's local extraction for the picker. */
app.get('/icons', async (c) => {
  const icons: Array<{
    id: string
    name: string
    keywords?: readonly string[]
    defaultColor?: string
    category?: string
    iconUrl: string
  }> = []
  for (const [adapterId, reg] of registeredRegistryAdapters()) {
    if (reg.meta.kind !== 'provider' || reg.icons === undefined) continue
    try {
      for (const icon of await reg.icons()) {
        icons.push({ ...icon, iconUrl: iconUrl(adapterId, icon.id) })
      }
    } catch {
      /* one source failing must not take the picker down */
    }
  }
  return c.json({ icons })
})

/** One preset icon by source adapter and slug, served by the plugin adapter's
 *  `icon` hook. */
app.get('/presets/icon/:source/:slug', (c) => {
  const reg = getRegistryAdapter(c.req.param('source'))
  const icon = reg?.icon?.(c.req.param('slug'))
  if (!icon) return c.json({ error: 'Icon not found' }, 404)
  return c.body(new Uint8Array(icon.bytes), 200, {
    'Content-Type': icon.contentType,
    'Cache-Control': 'no-cache',
  })
})

const DiscoverModelsSchema = z
  .object({
    provider: z.string().min(1).optional(),
    baseURL: z.string().min(1).optional(),
    api: z.string().min(1).optional(),
    apiKey: z.string().optional(),
  })
  .refine(v => Boolean(v.provider || v.baseURL), { message: 'provider or baseURL required' })

/** Ask the connected agent engine's provider seam which models a draft
 *  endpoint serves; lucky forwards the draft without saving it. */
app.post('/discover-models', async (c) => {
  const parsed = DiscoverModelsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  if (!isAgentRuntimeReady()) return c.json({ error: 'agent runtime not ready' }, 503)
  try {
    const models = await discoverProviderModels(parsed.data, c.req.raw.signal)
    return c.json({ models })
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 502)
  }
})

const MODALITIES = ['text', 'tts', 'image', 'audio', 'video', 'embedding'] as const

const ProviderBodySchema = z
  .object({
    baseUrl: z.string().min(1),
    apiKey: z.string(),
    api: z.string().min(1),
    displayName: z.string().optional(),
    icon: z.string().max(350_000).optional(),
    iconColor: z.string().optional(),
    category: z.enum(PROVIDER_CATEGORIES).optional(),
    apiKeyField: z.enum(PROVIDER_API_KEY_FIELDS).optional(),
    providerType: z.string().optional(),
    websiteUrl: z.string().optional(),
    meta: ProviderMetaSchema.optional(),
    models: z
      .array(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1),
          input: z.array(z.enum(MODALITIES)).min(1),
          output: z.array(z.enum(MODALITIES)).optional(),
          cost: z
            .object({
              input: z.number(),
              output: z.number(),
              cacheRead: z.number(),
              cacheWrite: z.number(),
            })
            .optional(),
          contextWindow: z.number().optional(),
          maxTokens: z.number().optional(),
          url: z.string().optional(),
          reasoningEfforts: z
            .union([
              z.literal(false),
              z.record(z.enum(REASONING_EFFORT_LEVELS), z.union([z.string(), z.null()])),
            ])
            .optional(),
        }),
      )
      .min(1),
  })
  // cc-switch parity with the store schema: unmodeled fields round-trip.
  .passthrough()

app.post('/', async (c) => {
  const raw = (await c.req.json().catch(() => null)) as unknown
  const parsed = ProviderBodySchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid provider payload', details: parsed.error.issues }, 400)
  const name = c.req.query('name')
  if (!name) return c.json({ error: 'Missing ?name= query param' }, 400)
  const { meta, ...provider } = parsed.data
  // A known coding-plan host gets its usage query pre-configured; a config the
  // form sent always wins.
  const usage = meta?.usage_script ?? codingPlanUsageFor(provider.baseUrl)?.usage_script
  try {
    const p = await addProvider(name, provider)
    writeUsageConfig(name, usage)
    dispatch(EVENTS.CONFIG_CHANGED)
    return c.json({ ok: true, provider: p }, 201)
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 409)
  }
})

app.put('/:name', async (c) => {
  const raw = (await c.req.json().catch(() => null)) as unknown
  const parsed = ProviderBodySchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid provider payload', details: parsed.error.issues }, 400)
  const { meta, ...provider } = parsed.data
  try {
    const name = c.req.param('name')
    const p = await updateProvider(name, provider)
    // The edit form carries no `meta`, and the usage config is not part of the
    // provider row — so an absent script means "leave it alone", never "clear
    // it". Writing unconditionally deleted a configured usage query on every
    // edit of that provider. The usage panel has its own endpoint to change it.
    if (meta?.usage_script) writeUsageConfig(name, meta.usage_script)
    dispatch(EVENTS.CONFIG_CHANGED)
    return c.json({ ok: true, provider: p })
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 404)
  }
})

app.delete('/:name', async (c) => {
  const name = c.req.param('name')
  try {
    await deleteProvider(name)
    writeUsageConfig(name, undefined)
    dispatch(EVENTS.CONFIG_CHANGED)
    return c.json({ ok: true })
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 404)
  }
})

/** Query one provider's usage from its saved configuration. Deliberately
 *  uncached: the answer is live third-party state that moves with no local file
 *  involved, and a stale card is worse than a slow one. Transport failures
 *  answer 502 so the client retries and keeps its last good value; every
 *  deterministic failure is a 200 carrying `success: false` — cc-switch's split. */
app.get('/:name/usage', async (c) => {
  const name = c.req.param('name')
  const provider = getEffectiveProvider(name)
  if (!provider) return c.json({ error: `Provider "${name}" not found` }, 404)
  try {
    return c.json(await queryProviderUsage(provider, loadConfig().providerUsage?.[name], c.req.raw.signal))
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 502)
  }
})

/** Run a script the caller has not saved yet — the modal's test button. */
app.post('/:name/usage/test', async (c) => {
  const name = c.req.param('name')
  const provider = getEffectiveProvider(name)
  if (!provider) return c.json({ error: `Provider "${name}" not found` }, 404)
  const parsed = UsageScriptSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid usage script', details: parsed.error.issues }, 400)
  try {
    return c.json(await queryProviderUsage(provider, parsed.data, c.req.raw.signal))
  } catch (e) {
    return c.json({ error: errorMessage(e) }, 502)
  }
})

/** Persist one provider's usage configuration. */
app.put('/:name/usage', async (c) => {
  const name = c.req.param('name')
  if (!getEffectiveProvider(name)) return c.json({ error: `Provider "${name}" not found` }, 404)
  const raw = (await c.req.json().catch(() => null)) as unknown
  const parsed = UsageScriptSchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: 'Invalid usage script', details: parsed.error.issues }, 400)
  writeUsageConfig(name, parsed.data)
  return c.json({ ok: true })
})

const DefaultBody = z.object({ modelId: z.string().min(1) })
app.post('/:name/default', async (c) => {
  const parsed = DefaultBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
  const name = c.req.param('name')
  const cfg = loadConfig()
  if (!(name in cfg.models.providers) && getEffectiveProvider(name) === undefined) {
    return c.json({ error: `Provider "${name}" not found` }, 404)
  }
  // Through the ONE writer: dsh's own `agentDefaultModel.saveSelection` is
  // what moves the global default.
  const primary = await setGlobalDefaultModel(`${name}/${parsed.data.modelId}`)
  dispatch(EVENTS.CONFIG_CHANGED)
  return c.json({ ok: true, primary })
})

export default app
