import { Hono } from "hono";
import { ttsService } from "@/services/tts.js";
import { loadConfig } from "@/config/index.js";
import { TTSRequestSchema, TtsPresetSchema } from "@/api/schemas.js";

const app = new Hono();

// Chunk size for the streaming response. 16 KB strikes a balance: large
// enough that chunk overhead is negligible, small enough that the first
// byte reaches the renderer quickly so <audio>.play() can start as soon
// as the first frame lands.
const STREAM_CHUNK_BYTES = 16 * 1024;

/** List the TTS engines the current config can dispatch to. The set is
 *  derived from `defaults.tts.primary` + every LLM provider's `tts`
 *  block, so the dropdown in the renderer's TTS editor always reflects
 *  what's actually wired up — no hardcoded provider list on the client. */
app.get("/engines", (c) => {
  return c.json({ engines: ttsService.listEngines() });
});

app.post("/", async (c) => {
  const parsed = TTSRequestSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { text, voice, ...opts } = parsed.data;
  // TTS engine is config-driven. The renderer no longer chooses the
  // engine per request — the active engine is determined by the
  // configured default. User preferences (voice / speed / volume /
  // pitch) come through in the request body's `tts` field.
  const engineId = loadConfig().defaults.tts.primary;
  const presetParsed = TtsPresetSchema.safeParse((await c.req.json().catch(() => ({}))).tts);
  const preset = presetParsed.success ? presetParsed.data : undefined;
  const mergedOpts = preset ? { ...opts, ...preset, extras: preset.extras } : opts;
  try {
    const audio = await ttsService.synthesize(text, voice, engineId, mergedOpts);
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