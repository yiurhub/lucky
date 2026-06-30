import { Hono } from "hono";
import { z } from "zod";
import { ttsService } from "@/services/tts.js";
import { loadConfig, writeConfig, reloadConfig } from "@/config/index.js";
import { addProvider, getEffectiveProviders } from "@/services/providers.js";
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
app.post("/engines", (c) => {
  const parsed = CreateEngineSchema.safeParse(c.req.json().catch(() => null));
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