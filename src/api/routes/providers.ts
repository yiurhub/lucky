// Providers — CRUD over ~/.lucky/providers.json + models.dev catalog browse.
//
// Endpoints:
//
//   GET    /              list effective providers (seed + local merged)
//   GET    /catalog?q=    fetch + filter models.dev catalog
//   POST   /              add a provider (body = full ProviderSchema payload)
//   PUT    /:name         update a provider
//   DELETE /:name         remove a provider
//   POST   /:name/default set defaults.model.primary to "<name>/<modelId>"
//
// The seed providers (from config.json) are returned with source="seed" —
// the UI disables edit/delete on those rows. Only "local" providers are
// mutable here.

import { Hono } from "hono";
import { z } from "zod";
import {
  addProvider, deleteProvider, fetchCatalog, getEffectiveProviders,
  searchCatalog, updateProvider,
} from "@/services/providers.js";
import { effectiveSources } from "@/services/registry.js";
import { loadConfig, reloadConfig, writeConfig } from "@/config/index.js";

const app = new Hono();

app.get("/", (c) => {
  const providers = Object.entries(getEffectiveProviders()).map(([name, p]) => ({
    id: name,
    displayName: p.displayName ?? name,
    baseUrl: p.baseUrl,
    api: p.api,
    apiKeySet: !!p.apiKey && p.apiKey !== "your-api-key",
    icon: p.icon,
    source: p.source,
    models: p.models.map((m) => ({
      id: m.id, name: m.name, input: m.input,
      cost: m.cost, contextWindow: m.contextWindow, maxTokens: m.maxTokens, url: m.url,
    })),
  }));
  return c.json({ providers });
});

app.get("/catalog", async (c) => {
  const q = c.req.query("q") ?? "";
  const sourceId = c.req.query("source") ?? "";
  const sources = effectiveSources("provider");
  const src = sourceId ? sources.find((s) => s.id === sourceId) : sources[0];
  if (!src) return c.json({ results: [], error: "no provider source enabled" }, 503);
  const adapter = src.adapter ?? "modelsdev";
  try {
    const catalog = await fetchCatalog(src.baseUrl, adapter);
    return c.json({ results: searchCatalog(catalog, q), source: src.id });
  } catch (e: any) {
    return c.json({ results: [], error: e?.message ?? String(e), source: src.id }, 502);
  }
});

app.get("/sources", (c) => {
  return c.json({ sources: effectiveSources("provider") });
});

// Body shape for POST/PUT — same as a single ProviderSchema payload.
// baseUrl + api + at least one model are required.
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
    return c.json({ ok: true, provider: p });
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 404);
  }
});

app.delete("/:name", (c) => {
  try {
    deleteProvider(c.req.param("name"));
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
  return c.json({ ok: true, primary: cfg.defaults.model.primary });
});

export default app;