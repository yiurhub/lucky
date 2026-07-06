import { Hono } from "hono";
import { z } from "zod";
import { join } from "path";
import { ttsService } from "@/services/tts.js";
import { loadConfig, writeConfig, reloadConfig, getLuckyDir } from "@/config/index.js";
import { getEffectiveProviders, getEffectiveProvider, updateProvider } from "@/services/providers.js";
import { addProvider } from "@/services/providers.js";
import { cachedJsonString, invalidate } from "@/services/cache.js";
import { TTSRequestSchema } from "@/api/schemas.js";

const app = new Hono();
const CONFIG_FILE = join(getLuckyDir(), "config.json");
const PROVIDERS_FILE = join(getLuckyDir(), "providers.json");
const ENGINES_KEY = "tts:engines";
const STREAM_CHUNK_BYTES = 16 * 1024;

app.get("/engines", async (c) => {
  const body = await cachedJsonString(ENGINES_KEY, [CONFIG_FILE, PROVIDERS_FILE], async () => {
    const cfg = loadConfig();
    return {
      active: cfg.defaults.tts.primary,
      engines: ttsService.listEngines(),
      providers: Object.entries(getEffectiveProviders()).map(([id, p]) => ({ id, baseUrl: p.baseUrl })),
    };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

const CreateEngineSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  url: z.string().url(),
  setActive: z.boolean().optional(),
});
app.post("/engines", async (c) => {
  const parsed = CreateEngineSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const { providerId, modelId, displayName, url, setActive } = parsed.data;
  const cfg = loadConfig();
  const store = getEffectiveProviders()[providerId];
  if (!store) return c.json({ error: `Provider "${providerId}" not found` }, 404);
  if (store.models.some((m) => m.id === modelId)) {
    return c.json({ error: `Model "${modelId}" already exists in provider "${providerId}"` }, 409);
  }
  try {
    addProvider(providerId, {
      baseUrl: store.baseUrl,
      apiKey: store.apiKey,
      api: store.api,
      displayName: store.displayName,
      ...(store.icon ? { icon: store.icon } : {}),
      models: [...store.models, { id: modelId, name: displayName, input: ["tts"], url }],
    });
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 409);
  }
  const engineId = `${providerId}/${modelId}`;
  if (setActive || !cfg.defaults.tts.primary) {
    cfg.defaults.tts.primary = engineId;
    writeConfig(cfg);
    reloadConfig();
  }
  ttsService.rebuild();
  invalidate(ENGINES_KEY);
  return c.json({ ok: true, engineId, active: cfg.defaults.tts.primary, engines: ttsService.listEngines() }, 201);
});

const UpdateEngineSchema = z.object({
  displayName: z.string().min(1),
  url: z.string().url().optional(),
  setActive: z.boolean().optional(),
});
app.put("/engines/:providerId/:modelId", async (c) => {
  const providerId = c.req.param("providerId");
  const modelId = c.req.param("modelId");
  const parsed = UpdateEngineSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const provider = getEffectiveProvider(providerId);
  if (provider) {
    const idx = provider.models.findIndex((m) => m.id === modelId);
    if (idx < 0) return c.json({ error: `Model "${modelId}" not found in provider "${providerId}"` }, 404);
    const modelPatch: { name: string; url?: string } = { name: parsed.data.displayName };
    if (parsed.data.url !== undefined) modelPatch.url = parsed.data.url;
    const updated = { ...provider, models: provider.models.map((m, i) => i === idx ? { ...m, ...modelPatch } : m) };
    try {
      updateProvider(providerId, updated);
    } catch (e: any) {
      return c.json({ error: e.message ?? String(e) }, 409);
    }
  }
  ttsService.rebuild();
  let active = loadConfig().defaults.tts.primary;
  if (parsed.data.setActive) {
    const engine = ttsService.listEngines().find((e) => e.providerId === providerId && e.modelId === modelId);
    if (engine) {
      const cfg = loadConfig();
      cfg.defaults.tts.primary = engine.id;
      writeConfig(cfg);
      reloadConfig();
      active = engine.id;
    }
  }
  invalidate(ENGINES_KEY);
  const engine = ttsService.listEngines().find((e) => e.providerId === providerId && e.modelId === modelId);
  return c.json({ ok: true, engine, engines: ttsService.listEngines(), active });
});

app.delete("/engines/:providerId/:modelId", (c) => {
  const providerId = c.req.param("providerId");
  const modelId = c.req.param("modelId");
  const provider = getEffectiveProvider(providerId);
  if (!provider) return c.json({ error: `Provider "${providerId}" not found` }, 404);
  if (!provider.models.some((m) => m.id === modelId)) {
    return c.json({ error: `Model "${modelId}" not found in provider "${providerId}"` }, 404);
  }
  const engineId = `${providerId}/${modelId}`;
  const cfg = loadConfig();
  const wasActive = cfg.defaults.tts.primary === engineId;
  const updated = { ...provider, models: provider.models.filter((m) => m.id !== modelId) };
  try {
    updateProvider(providerId, updated);
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 409);
  }
  ttsService.rebuild();
  invalidate(ENGINES_KEY);
  if (wasActive) {
    cfg.defaults.tts.primary = ttsService.listEngines()[0]?.id ?? "";
    writeConfig(cfg);
    reloadConfig();
  }
  return c.json({ ok: true, active: cfg.defaults.tts.primary, engines: ttsService.listEngines() });
});

app.post("/", async (c) => {
  const parsed = TTSRequestSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const engineId = loadConfig().defaults.tts.primary;

  try {
    const audio = await ttsService.synthesize(engineId, parsed.data);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < audio.byteLength; offset += STREAM_CHUNK_BYTES) {
          controller.enqueue(new Uint8Array(audio.slice(offset, offset + STREAM_CHUNK_BYTES)));
        }
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type":     "audio/mpeg",
        "Content-Length":   String(audio.byteLength),
        "Cache-Control":     "no-store",
        "Transfer-Encoding": "chunked",
      },
    });
  } catch (e: any) {
    if (e.message.startsWith("Unknown TTS engine")) return c.json({ error: e.message }, 400);
    return c.json({ error: e.message }, 500);
  }
});

export default app;
