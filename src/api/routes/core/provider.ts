// Providers — CRUD over ~/.lucky/providers.json + models.dev catalog browse.

import { Hono } from "hono";
import { z } from "zod";
import { join } from "path";
import {
  addProvider, deleteProvider, fetchCatalog, getEffectiveProviders,
  searchCatalog, updateProvider,
} from "@/services/providers/providers.js";
import { effectiveSources } from "@/services/plugins/registry.js";
import { loadConfig, reloadConfig, writeConfig, getLuckyDir } from "@/config/index.js";
import { cachedJsonString, invalidate } from "@/services/bootstrap/cache.js";

const app = new Hono();
const PROVIDERS_FILE = join(getLuckyDir(), "providers.json");
const CONFIG_FILE = join(getLuckyDir(), "config.json");
const REGISTRIES_FILE = join(getLuckyDir(), "registries.json");
const LIST_KEY = "providers:list";
const SOURCES_KEY = "providers:sources";

app.get("/", async (c) => {
  const body = await cachedJsonString(LIST_KEY, [PROVIDERS_FILE, CONFIG_FILE], async () => {
    const cfg = loadConfig();
    const providers = Object.entries(getEffectiveProviders()).map(([name, p]) => ({
      id: name,
      displayName: p.displayName ?? name,
      baseUrl: p.baseUrl,
      api: p.api,
      apiKey: p.apiKey,
      icon: p.icon,
      source: p.source,
      models: p.models.map((m) => ({
        id: m.id, name: m.name, input: m.input,
        cost: m.cost, contextWindow: m.contextWindow, maxTokens: m.maxTokens, url: m.url,
      })),
    }));
    // Surface the live default so the list can badge the card that currently
    // holds it. The cache is keyed off CONFIG_FILE, so a setDefault write
    // (which mutates config.json) invalidates this row on the next read.
    return { providers, defaultModel: cfg.defaults?.model?.primary ?? "" };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

// ponytail: every request re-downloads the full models.dev JSON (~5MB) and
// re-runs the local filter. Pagination on the wire is fixed here; the upstream
// fetch should move to a TTL cache when traffic warrants.
const CATALOG_PAGE = 60;
app.get("/catalog", async (c) => {
  const q = c.req.query("q") ?? "";
  const sourceId = c.req.query("source") ?? "";
  const offset = Math.max(0, Number.parseInt(c.req.query("offset") ?? "0", 10) || 0);
  const limit = Math.max(1, Math.min(200, Number.parseInt(c.req.query("limit") ?? String(CATALOG_PAGE), 10) || CATALOG_PAGE));
  const sources = await effectiveSources("provider");
  const src = sourceId ? sources.find((s) => s.id === sourceId) : sources[0];
  if (!src) return c.json({ results: [], total: 0, error: "no provider source enabled" }, 503);
  const adapter = (src.adapter ?? "modelsdev") as "modelsdev" | "openai" | "anthropic";
  try {
    const catalog = await fetchCatalog(src.baseUrl, adapter);
    const filtered = searchCatalog(catalog, q);
    return c.json({ results: filtered.slice(offset, offset + limit), total: filtered.length, source: src.id });
  } catch (e: any) {
    return c.json({ results: [], total: 0, error: e?.message ?? String(e), source: src.id }, 502);
  }
});

app.get("/sources", async (c) => {
  const body = await cachedJsonString(SOURCES_KEY, [REGISTRIES_FILE, CONFIG_FILE], async () => ({
    sources: await effectiveSources("provider"),
  }));
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

const ProviderBodySchema = z.object({
  baseUrl: z.string().min(1),
  apiKey: z.string(),
  api: z.string().min(1),
  displayName: z.string().optional(),
  icon: z.string().optional(),
  models: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    input: z.array(z.enum(["text", "tts"])).min(1),
    cost: z.object({
      input: z.number(), output: z.number(),
      cacheRead: z.number(), cacheWrite: z.number(),
    }).optional(),
    contextWindow: z.number().optional(),
    maxTokens: z.number().optional(),
    url: z.string().optional(),
  })).min(1),
});

app.post("/", async (c) => {
  const raw = await c.req.json().catch(() => null);
  const parsed = ProviderBodySchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid provider payload", details: parsed.error.issues }, 400);
  const name = c.req.query("name");
  if (!name) return c.json({ error: "Missing ?name= query param" }, 400);
  try {
    const p = addProvider(name, parsed.data);
    invalidate(LIST_KEY);
    return c.json({ ok: true, provider: p }, 201);
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 409);
  }
});

app.put("/:name", async (c) => {
  const raw = await c.req.json().catch(() => null);
  const parsed = ProviderBodySchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid provider payload", details: parsed.error.issues }, 400);
  try {
    const p = updateProvider(c.req.param("name"), parsed.data);
    invalidate(LIST_KEY);
    return c.json({ ok: true, provider: p });
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 404);
  }
});

app.delete("/:name", (c) => {
  try {
    deleteProvider(c.req.param("name"));
    invalidate(LIST_KEY);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 404);
  }
});

const DefaultBody = z.object({ modelId: z.string().min(1) });
app.post("/:name/default", async (c) => {
  const parsed = DefaultBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid body" }, 400);
  const name = c.req.param("name");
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
