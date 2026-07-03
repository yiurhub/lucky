import { Hono } from "hono";
import { z } from "zod";
import { ttsService } from "@/services/tts.js";
import { loadConfig, writeConfig, reloadConfig } from "@/config/index.js";
import { addProvider, getEffectiveProviders, getEffectiveProvider, updateProvider } from "@/services/providers.js";
import { TTSRequestSchema } from "@/api/schemas.js";

const app = new Hono();

// Chunk size for the streaming response. 16 KB strikes a balance: large
// enough that chunk overhead is negligible, small enough that the first
// byte reaches the renderer quickly so <audio>.play() can start as soon
// as the first frame lands.
const STREAM_CHUNK_BYTES = 16 * 1024;

/** List the TTS engines the current config can dispatch to + the
 *  active engine (`defaults.tts.primary`) + the providers the user
 *  can add a TTS model to. The renderer reads this so its voice
 *  picker knows which engine to show voices for AND the engine-create
 *  modal has the provider dropdown pre-populated. The frontend no
 *  longer picks engines per request — backend chooses. */
app.get("/engines", (c) => {
  const cfg = loadConfig();
  return c.json({
    active: cfg.defaults.tts.primary,
    engines: ttsService.listEngines(),
    providers: Object.entries(getEffectiveProviders()).map(([id, p]) => ({ id, baseUrl: p.baseUrl })),
  });
});

/** Body for creating a TTS engine. Goes through the providers service —
 *  if `providerId` already exists in providers.json, the new model is
 *  appended; if not, the provider is created (minimal seed: baseUrl +
 *  apiKey inherited from the matching config.json provider when one
 *  exists). Auto-becomes the active engine when no active engine was
 *  set or the caller passed `setActive: true`. */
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
  return c.json({ ok: true, engineId, active: cfg.defaults.tts.primary, engines: ttsService.listEngines() }, 201);
});

/** Edit an existing TTS engine — patch the underlying model's displayName
 *  + url while preserving every other model field (cost / contextWindow
 *  / output / …). Engine identity = (providerId, modelId); both are
 *  path params, neither is editable here. `url` is optional because
 *  the built-in `edge` engine has none — sending `""` would 400 on
 *  the URL validator, so the modal omits the field for url-less
 *  engines and the route only writes the new value when present.
 *  The list's 切换 button also flows through here with
 *  `setActive: true` + the current displayName / url — keeps the
 *  engine-edit endpoint as the single mutation point. */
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
  // Provider-backed engines: rewrite the model's displayName + url
  // in providers.json. Edge has no provider entry, so the user can
  // only change activation on it — displayName is read-only code.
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
  const engine = ttsService.listEngines().find((e) => e.providerId === providerId && e.modelId === modelId);
  return c.json({ ok: true, engine, engines: ttsService.listEngines(), active });
});

/** Promote an engine to `defaults.tts.primary`. The PATCH route
 *  above already accepts `setActive: true` and writes the primary
 *  config; the list's 切换 button reuses that path with the row's
 *  current displayName + url, so no separate endpoint is needed. */

/** Remove a TTS engine from its provider. If the deleted engine was
 *  `defaults.tts.primary`, the primary rolls back to the first remaining
 *  engine (typically `edge`) so chat-TTS never points at a missing id. */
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
  // Splice first, then rebuild before deciding the next active — the
  // candidate list must NOT include the engine we're removing.
  const updated = { ...provider, models: provider.models.filter((m) => m.id !== modelId) };
  try {
    updateProvider(providerId, updated);
  } catch (e: any) {
    return c.json({ error: e.message ?? String(e) }, 409);
  }
  ttsService.rebuild();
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
  // Engine id is config-driven. The renderer never names a provider.
  const engineId = loadConfig().defaults.tts.primary;

  try {
    const audio = await ttsService.synthesize(engineId, parsed.data);
    // Stream the encoded audio as a chunked transfer so the renderer's
    // <audio> element can start playback before the full body has
    // arrived. The current TTS engine is synchronous (awaits the full
    // provider response), so the practical effect is the first chunk
    // shipping as soon as the provider call returns; a future async-
    // iterable engine can plug into the same envelope by yielding into
    // the same controller.enqueue() call.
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