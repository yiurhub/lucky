import { Hono } from "hono";
import { z } from "zod";
import { ttsService } from "@/services/tts.js";
import { loadConfig } from "@/config/index.js";

const app = new Hono();

const TTSRequestSchema = z.object({
  text:   z.string().min(1).max(5000),
  voice:  z.string().min(1),
  speed:  z.number().min(0.5).max(2.0).optional(),
  volume: z.number().min(0).max(1).optional(),
  pitch:  z.number().min(-20).max(20).optional(),
});

app.post("/", async (c) => {
  const parsed = TTSRequestSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { text, voice, ...opts } = parsed.data;
  // TTS engine is config-driven (defaults.tts.primary). Frontend doesn't
  // choose at request time — the active engine is determined by config and
  // rebuilt on config change.
  const engineId = loadConfig().defaults.tts.primary;
  try {
    const audio = await ttsService.synthesize(text, voice, engineId, opts);
    return new Response(audio, {
      status: 200,
      headers: {
        "Content-Type":  "audio/mpeg",
        "Content-Length": String(audio.byteLength),
        "Cache-Control":  "no-store",
      },
    });
  } catch (e: any) {
    if (e.message.startsWith("Unknown TTS engine")) return c.json({ error: e.message }, 400);
    return c.json({ error: e.message }, 500);
  }
});

export default app;