// Providers — CRUD over the dsh settings provider store + models.dev catalog browse.

import { join } from 'path';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  addProvider,
  catalogDetail,
  deleteProvider,
  fetchCatalogCached,
  getEffectiveProviders,
  providersVersion,
  searchCatalog,
  updateProvider,
} from '@/services/providers/providers.js';
import { effectiveSources } from '@/services/registries.js';
import type { ProviderPresetItem } from '@/services/providers/presets.js';
import { PROVIDER_API_KEY_FIELDS, PROVIDER_CATEGORIES } from '@/config/schemas.js';
import { loadConfig, reloadConfig, writeConfig, getLuckyDir } from '@/config/index.js';
import { cachedJsonString, invalidate } from '@/services/bootstrap/cache.js';

const app = new Hono();
const CONFIG_FILE = join(getLuckyDir(), 'config.json');
const REGISTRIES_FILE = join(getLuckyDir(), 'registries.json');
const LIST_KEY = 'providers:list';
const SOURCES_KEY = 'providers:sources';

app.get('/', async (c) => {
  const body = await cachedJsonString(`${LIST_KEY}:${providersVersion()}`, [CONFIG_FILE], async () => {
    const cfg = loadConfig();
    const providers = Object.entries(getEffectiveProviders()).map(([name, p]) => ({
      id: name,
      displayName: p.displayName ?? name,
      baseUrl: p.baseUrl,
      api: p.api,
      apiKey: p.apiKey,
      icon: p.icon,
      iconColor: p.iconColor,
      category: p.category,
      apiKeyField: p.apiKeyField,
      providerType: p.providerType,
      websiteUrl: p.websiteUrl,
      source: p.source,
      models: p.models.map((m) => ({
        id: m.id,
        name: m.name,
        input: m.input,
        output: m.output,
        cost: m.cost,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        url: m.url,
      })),
    }));
    // Surface the live default so the list can badge the card that currently
    // holds it. The cache is keyed off CONFIG_FILE, so a setDefault write
    // (which mutates config.json) invalidates this row on the next read.
    return { providers, defaultModel: cfg.defaults?.model?.primary ?? '' };
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

// ponytail: every page re-runs the local filter over the cached dump; the
// ~5MB models.dev download itself now rides fetchCatalogCached's TTL.
const CATALOG_PAGE = 60;
app.get('/catalog', async (c) => {
  const q = c.req.query('q') ?? '';
  const sourceId = c.req.query('source') ?? '';
  const offset = Math.max(0, Number.parseInt(c.req.query('offset') ?? '0', 10) || 0);
  const limit = Math.max(
    1,
    Math.min(200, Number.parseInt(c.req.query('limit') ?? String(CATALOG_PAGE), 10) || CATALOG_PAGE)
  );
  const sources = await effectiveSources('provider');

  // Unified search across all enabled provider sources
  const allResults: Array<{
    providerId: string;
    providerName: string;
    model: { id: string; name: string; input: string[]; toolCall?: boolean };
    baseUrl: string;
    api: string;
    source: string;
    icon?: string;
    iconColor?: string;
    category?: string;
    websiteUrl?: string;
  }> = [];

  for (const src of sources) {
    const adapter = src.adapter ?? 'modelsdev';
    try {
      if (adapter === 'presets') {
        // Presets: search in-memory over PROVIDER_PRESETS + CURATED_MODELS
        const { PROVIDER_PRESETS, CURATED_MODELS } = await import('@/services/providers/presets.js');
        const query = q.trim().toLowerCase();
        for (const p of PROVIDER_PRESETS) {
          const models = CURATED_MODELS[p.id] ?? [];
          const text = `${p.id} ${p.name} ${models.join(' ')}`.toLowerCase();
          if (query.length >= 2 && !text.includes(query)) continue;
          for (const m of models) {
            allResults.push({
              providerId: p.id,
              providerName: p.name,
              model: { id: m, name: m, input: ['text'] as string[], toolCall: true },
              baseUrl: p.baseUrl,
              api: p.api,
              source: src.id,
              ...(p.icon ? { icon: p.icon } : {}),
              ...(p.iconColor ? { iconColor: p.iconColor } : {}),
              ...(p.category ? { category: p.category } : {}),
              ...(p.websiteUrl ? { websiteUrl: p.websiteUrl } : {}),
            });
          }
        }
      } else {
        // External catalog (models.dev, openai, anthropic) — TTL-cached
        // single-flight fetch, so page 2+ never re-downloads the dump.
        const catalog = await fetchCatalogCached(src.baseUrl, adapter as 'modelsdev' | 'openai' | 'anthropic');
        const filtered = searchCatalog(catalog, q);
        for (const e of filtered) {
          allResults.push({ ...e, source: src.id });
        }
      }
    } catch {
      /* per-source failures are non-fatal */
    }
  }

  // Filter by specific source if requested
  const filtered = sourceId ? allResults.filter((r) => r.source === sourceId) : allResults;
  return c.json({ results: filtered.slice(offset, offset + limit), total: filtered.length });
});

/** One provider (+ optional pinned model) deep preview — the hub detail
 *  view's data. `source` resolves through the provider sources; missing
 *  falls back to the models.dev built-in. */
app.get('/catalog/detail', async (c) => {
  const providerId = c.req.query('provider') ?? '';
  if (!providerId) return c.json({ error: 'Missing ?provider= query param' }, 400);
  const modelId = c.req.query('model') || undefined;
  const sourceId = c.req.query('source') || undefined;
  const sources = await effectiveSources('provider');
  const src =
    (sourceId ? sources.find((s) => s.id === sourceId) : undefined) ??
    sources.find((s) => s.id === 'models.dev') ??
    sources[0];
  if (!src) return c.json({ error: 'No provider source available' }, 404);
  try {
    const detail = await catalogDetail(src, providerId, modelId);
    if (!detail) return c.json({ error: 'Not found' }, 404);
    return c.json({ preview: { kind: 'provider', providerId, ...detail } });
  } catch (e: any) {
    return c.json({ error: e?.message ?? String(e) }, 502);
  }
});

app.get('/sources', async (c) => {
  const body = await cachedJsonString(SOURCES_KEY, [REGISTRIES_FILE, CONFIG_FILE], async () => ({
    sources: await effectiveSources('provider'),
  }));
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

/** Unified provider search — fans out across all enabled provider sources
 *  (presets + modelsdev + custom), same pattern as /skills/search and /mcp/search. */
app.get('/search', async (c) => {
  const q = c.req.query('q') ?? '';
  if (q.trim().length < 2) return c.json({ results: [] });
  const { search } = await import('@/services/registries.js');
  const { results, errors } = await search('provider', q);
  return c.json({ results, error: errors.length ? errors.join('; ') : undefined });
});

/** Provider presets — the built-in quick-fill table for the add-provider
 *  dialog (cc-switch's `*ProviderPresets.ts` port). Provider-level: each entry
 *  carries the fields the form needs plus the curated model list, so the
 *  frontend can fill the whole form from one click without a catalog query. */
app.get('/presets', async (c) => {
  const { PROVIDER_PRESETS, CURATED_MODELS } = await import('@/services/providers/presets.js');
  return c.json({
    presets: PROVIDER_PRESETS.map((p): ProviderPresetItem => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      api: p.api,
      ...(p.icon ? { icon: p.icon } : {}),
      ...(p.iconColor ? { iconColor: p.iconColor } : {}),
      ...(p.category ? { category: p.category } : {}),
      ...(p.websiteUrl ? { websiteUrl: p.websiteUrl } : {}),
      models: CURATED_MODELS[p.id] ?? [],
    })),
  });
});

const MODALITIES = ['text', 'tts', 'image', 'audio', 'video', 'embedding'] as const;

const ProviderBodySchema = z
  .object({
    baseUrl: z.string().min(1),
    apiKey: z.string(),
    api: z.string().min(1),
    displayName: z.string().optional(),
    icon: z.string().optional(),
    iconColor: z.string().optional(),
    category: z.enum(PROVIDER_CATEGORIES).optional(),
    apiKeyField: z.enum(PROVIDER_API_KEY_FIELDS).optional(),
    providerType: z.string().optional(),
    websiteUrl: z.string().optional(),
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
        })
      )
      .min(1),
  })
  // cc-switch parity with the store schema: unmodeled fields round-trip.
  .passthrough();

app.post('/', async (c) => {
  const raw = await c.req.json().catch(() => null);
  const parsed = ProviderBodySchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'Invalid provider payload', details: parsed.error.issues }, 400);
  const name = c.req.query('name');
  if (!name) return c.json({ error: 'Missing ?name= query param' }, 400);
  try {
    const p = addProvider(name, parsed.data);
    invalidate(LIST_KEY);
    return c.json({ ok: true, provider: p }, 201);
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 409);
  }
});

app.put('/:name', async (c) => {
  const raw = await c.req.json().catch(() => null);
  const parsed = ProviderBodySchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'Invalid provider payload', details: parsed.error.issues }, 400);
  try {
    const p = updateProvider(c.req.param('name'), parsed.data);
    invalidate(LIST_KEY);
    return c.json({ ok: true, provider: p });
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 404);
  }
});

app.delete('/:name', (c) => {
  try {
    deleteProvider(c.req.param('name'));
    invalidate(LIST_KEY);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 404);
  }
});

const DefaultBody = z.object({ modelId: z.string().min(1) });
app.post('/:name/default', async (c) => {
  const parsed = DefaultBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid body' }, 400);
  const name = c.req.param('name');
  const cfg = loadConfig();
  if (!cfg.models?.providers?.[name] && !getEffectiveProviders()[name]) {
    return c.json({ error: `Provider "${name}" not found` }, 404);
  }
  cfg.defaults.model.primary = `${name}/${parsed.data.modelId}`;
  writeConfig(cfg);
  reloadConfig();
  invalidate(LIST_KEY);
  return c.json({ ok: true, primary: cfg.defaults.model.primary });
});

export default app;
