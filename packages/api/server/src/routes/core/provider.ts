// Providers — CRUD over the dsh settings provider store + models.dev catalog browse.

import { join } from 'path';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  addProvider,
  catalogDetail,
  deleteProvider,
  fetchCatalogCached,
  getEffectiveProvider,
  getEffectiveProviders,
  providersVersion,
  searchCatalog,
  updateProvider,
} from '@lucky/services-providers/providers.js';
import { codingPlanUsageFor } from '@lucky/services-providers/coding-plan.js';
import { queryProviderUsage } from '@lucky/services-providers/usage-query.js';
import { effectiveSources } from '@lucky/services-core/registries.js';
import type { ProviderPresetItem } from '@lucky/services-providers/presets.js';
import {
  PROVIDER_API_KEY_FIELDS,
  PROVIDER_CATEGORIES,
  ProviderMetaSchema,
  UsageScriptSchema,
} from '@lucky/config-core';
import type { UsageScript } from '@lucky/config-core';
import { loadConfig, reloadConfig, writeConfig, getLuckyDir } from '@lucky/config-core';
import { cachedJsonString, invalidate } from '@lucky/services-bootstrap/cache.js';

const app = new Hono();
const CONFIG_FILE = join(getLuckyDir(), 'config.json');
const REGISTRIES_FILE = join(getLuckyDir(), 'registries.json');
const LIST_KEY = 'providers:list';
const SOURCES_KEY = 'providers:sources';

/** Coding-plan usage configs live in config.json, never on the provider row:
 *  the dsh settings section that durably holds profiles drops any key its
 *  schema does not declare, so a lucky-only extension would not survive. */
function writeUsageConfig(name: string, config: UsageScript | undefined): void {
  const cfg = loadConfig();
  const usage = { ...(cfg.providerUsage ?? {}) };
  if (config) usage[name] = config;
  else delete usage[name];
  cfg.providerUsage = usage;
  writeConfig(cfg);
  reloadConfig();
}

app.get('/', async (c) => {
  const body = await cachedJsonString(`${LIST_KEY}:${providersVersion()}`, [CONFIG_FILE], async () => {    const cfg = loadConfig();
    const usageConfigs = cfg.providerUsage ?? {};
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
      // Carries the coding-plan usage config — the row renders its quota from
      // this, and the edit form seeds from it.
      meta: usageConfigs[name] ? { usage_script: usageConfigs[name] } : undefined,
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
    // This is lucky's OWN default (`config.defaults.model.primary`, the one
    // its off-session turns use) — a session's bound model is a different
    // thing and never moves it.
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
        const { PROVIDER_PRESETS, CURATED_MODELS } = await import('@lucky/services-providers/presets.js');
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
  const { search } = await import('@lucky/services-core/registries.js');
  const { results, errors } = await search('provider', q);
  return c.json({ results, error: errors.length ? errors.join('; ') : undefined });
});

/** Provider presets — the built-in quick-fill table for the add-provider
 *  dialog (cc-switch's `*ProviderPresets.ts` port). Provider-level: each entry
 *  carries the fields the form needs plus the curated model list, so the
 *  frontend can fill the whole form from one click without a catalog query. */
app.get('/presets', async (c) => {
  const { PROVIDER_PRESETS, CURATED_MODELS } = await import('@lucky/services-providers/presets.js');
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
      ...(p.apiKeyField ? { apiKeyField: p.apiKeyField } : {}),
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
  const { meta, ...provider } = parsed.data;
  // A known coding-plan host gets its usage query pre-configured; a config the
  // form sent always wins.
  const usage = meta?.usage_script ?? codingPlanUsageFor(provider.baseUrl)?.usage_script;
  try {
    const p = addProvider(name, provider);
    writeUsageConfig(name, usage);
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
  const { meta, ...provider } = parsed.data;
  try {
    const name = c.req.param('name');
    const p = updateProvider(name, provider);
    // The edit form carries no `meta`, and the usage config is not part of the
    // provider row — so an absent script means "leave it alone", never "clear
    // it". Writing unconditionally deleted a configured usage query on every
    // edit of that provider. The usage panel has its own endpoint to change it.
    if (meta?.usage_script) writeUsageConfig(name, meta.usage_script);
    invalidate(LIST_KEY);
    return c.json({ ok: true, provider: p });
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 404);
  }
});

app.delete('/:name', (c) => {
  const name = c.req.param('name');
  try {
    deleteProvider(name);
    writeUsageConfig(name, undefined);
    invalidate(LIST_KEY);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 404);
  }
});

/** Query one provider's usage from its saved configuration. Deliberately
 *  uncached: the answer is live third-party state that moves with no local file
 *  involved, and a stale card is worse than a slow one. Transport failures
 *  answer 502 so the client retries and keeps its last good value; every
 *  deterministic failure is a 200 carrying `success: false` — cc-switch's split. */
app.get('/:name/usage', async (c) => {
  const name = c.req.param('name');
  const provider = getEffectiveProvider(name);
  if (!provider) return c.json({ error: `Provider "${name}" not found` }, 404);
  try {
    return c.json(await queryProviderUsage(provider, loadConfig().providerUsage?.[name], c.req.raw.signal));
  } catch (e: any) {
    return c.json({ error: e?.message ?? String(e) }, 502);
  }
});

/** Run a script the caller has not saved yet — the modal's test button. */
app.post('/:name/usage/test', async (c) => {
  const name = c.req.param('name');
  const provider = getEffectiveProvider(name);
  if (!provider) return c.json({ error: `Provider "${name}" not found` }, 404);
  const parsed = UsageScriptSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid usage script', details: parsed.error.issues }, 400);
  try {
    return c.json(await queryProviderUsage(provider, parsed.data, c.req.raw.signal));
  } catch (e: any) {
    return c.json({ error: e?.message ?? String(e) }, 502);
  }
});

/** Persist one provider's usage configuration. */
app.put('/:name/usage', async (c) => {
  const name = c.req.param('name');
  if (!getEffectiveProvider(name)) return c.json({ error: `Provider "${name}" not found` }, 404);
  const raw = await c.req.json().catch(() => null);
  const parsed = UsageScriptSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'Invalid usage script', details: parsed.error.issues }, 400);
  writeUsageConfig(name, parsed.data);
  invalidate(LIST_KEY);
  return c.json({ ok: true });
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
