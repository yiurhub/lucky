import createLogger from "@/utils/logger.js";
import { loadConfig } from "@/config/index.js";

const log = createLogger("tts");

/** Raw TTS knobs the /api/v1/tts request carries on its own body
 *  (voice + speed + volume + pitch). These are NOT the preset — the
 *  preset is the JSON `body` template the engine substitutes against.
 *  The renderer's request supplies both. */
export interface TTSOptions {
  speed?: number;        // 0.5 - 2.0
  volume?: number;       // 0 - 1
  pitch?: number;        // -20 - 20
  /** Optional body template from the active preset. When present,
   *  the engine substitutes `:text` `:voice` `:speed` `:volume`
   *  `:pitch` against the request payload and forwards the rest as
   *  static defaults. When absent, the engine falls back to its
   *  own built-in body shape. */
  body?: Record<string, unknown>;
}

export interface TTSEngine {
  readonly id: string;
  readonly displayName: string;
  synthesize(data: {
    text: string;
    voice: string;
    speed?: number;
    volume?: number;
    pitch?: number;
    body?: Record<string, unknown>;
  }): Promise<ArrayBuffer>;
}

/** What every engine's synthesize receives. The route hands the
 *  parsed request data straight through; engines know how to unpack
 *  + substitute placeholders. */
export type TTSRequest = {
  text: string;
  voice: string;
  speed?: number;
  volume?: number;
  pitch?: number;
  body?: Record<string, unknown>;
};

// ── Edge TTS (special: msedge-tts npm package, no credentials) ──
class EdgeTTSEngine implements TTSEngine {
  readonly id = "edge";
  readonly displayName = "Microsoft Edge TTS";
  async synthesize(data: TTSRequest): Promise<ArrayBuffer> {
    const { MsEdgeTTS, OUTPUT_FORMAT } = await import("msedge-tts");
    const tts = new MsEdgeTTS();
    await tts.setMetadata(data.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const rate = data.speed ? `${Math.round((data.speed - 1) * 100)}%` : undefined;
    const { audioStream } = tts.toStream(data.text, { rate });
    const chunks: Buffer[] = [];
    for await (const chunk of audioStream) chunks.push(chunk);
    return Buffer.concat(chunks).buffer as ArrayBuffer;
  }
}

// ── Generic HTTP TTS engine ─────────────────────────────────────────────
//
// One engine class for every HTTP-based TTS provider. The body is a
// JSON template — either user-provided (the active preset's `body`,
// which the renderer edits from the settings window) or engine-built
// (when no preset ships one). Substitution happens in `substitute()`
// below; `:text` / `:voice` / `:speed` / `:volume` / `:pitch` are
// replaced against the request payload, everything else is forwarded
// as-is. `model` is auto-injected at the top level from the model's
// id (so the preset never has to carry it).
//
// Response extraction inspects the response's Content-Type:
//   - `audio/*` → raw bytes (OpenAI / ElevenLabs / most modern TTS APIs)
//   - JSON      → look for `data.audio` or `audio` as hex
//                 (JSON-wrapped audio providers)
class GenericHttpTTSEngine implements TTSEngine {
  readonly displayName: string;

  constructor(
    readonly id: string,
    private providerId: string,
    private modelId: string,
    private url: string,
  ) {
    this.displayName = `${providerId}/${modelId}`;
  }

  async synthesize(data: TTSRequest): Promise<ArrayBuffer> {
    const cfg = loadConfig();
    const provider = cfg.models.providers[this.providerId];
    // apiKey is config (NOT a preset field). The renderer doesn't
    // ship credentials — backend config owns them.
    const apiKey = provider?.apiKey;
    if (!apiKey || apiKey === "your-api-key") {
      throw new Error(`TTS ${this.providerId}: provider apiKey 未配置 (请在 ~/.lucky/config.json 里设置)`);
    }

    // Body source order: preset.body > engine built-in fallback. The
    // preset wins because the user explicitly edited it; the built-in
    // exists for first-runs before any preset exists.
    const template: Record<string, unknown> = data.body ?? defaultBodyFor(this.providerId);
    const body = substitute(template, {
      text: data.text,
      voice: data.voice,
      speed: data.speed ?? 1.0,
      volume: data.volume ?? 0.8,
      pitch: data.pitch ?? 0,
    }) as Record<string, unknown>;
    body.model = this.modelId;

    const res = await fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`TTS ${this.providerId} ${this.modelId} ${res.status}: ${await res.text()}`);
    return extractAudio(res);
  }
}

/** Engine-side fallback when the active preset has no body (first-run
 *  or empty preset). Each provider gets its native request shape so
 *  the engine still works without a preset being configured. New
 *  providers add a branch here. */
function defaultBodyFor(providerId: string): Record<string, unknown> {
  switch (providerId) {
    case "minimax":
      return {
        text: ":text",
        stream: false,
        voice_setting: { voice_id: ":voice", speed: ":speed", vol: ":volume", pitch: ":pitch" },
        pronunciation_dict: { tone: [] },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
        subtitle_enable: false,
      };
    default:
      // OpenAI-compatible. Most modern TTS APIs accept this shape.
      return {
        input: ":text",
        voice: ":voice",
        response_format: "mp3",
        speed: ":speed",
      };
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────

/** Recursively walk a JSON body template and replace `:name` placeholders
 *  with values from `vars`. Unknown placeholder names are left as-is so
 *  misconfigurations surface visibly.
 *
 *  Two modes, chosen by what the placeholder is doing inside the template:
 *
 *  1. Whole-string placeholder (the string value IS the placeholder,
 *     e.g. `speed: ":speed"`). Return the raw `vars[name]` value
 *     unchanged — number stays a number, bool stays a bool, string
 *     stays a string — so `JSON.stringify` of the body encodes the
 *     right JSON literal type. Without this, a number `0.8` would
 *     become `"0.8"` (quoted string) and any strict-typed TTS / chat
 *     endpoint that requires `speed` as a numeric would reject the
 *     body as `Mismatch type int64 with value string`.
 *
 *  2. Substring placeholder inside a longer string
 *     (e.g. `"prefix :name suffix"`). Replace with
 *     `JSON.stringify(value)` for numbers/booleans (keeps the result a
 *     syntactically-valid string) or `String(value)` for strings. */
function substitute(template: unknown, vars: Record<string, unknown>): unknown {
  if (typeof template === "string") {
    const whole = template.match(/^:(\w+)$/);
    if (whole) {
      const v = vars[whole[1]];
      return v === undefined ? template : v;
    }
    return template.replace(/:(\w+)/g, (_, name) => {
      if (!(name in vars)) return `:${name}`;
      const v = vars[name];
      if (typeof v === "number" || typeof v === "boolean") return JSON.stringify(v);
      return String(v);
    });
  }
  if (Array.isArray(template)) return template.map((v) => substitute(v, vars));
  if (template && typeof template === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(template)) out[k] = substitute(v, vars);
    return out;
  }
  return template;
}

/** Hex string → ArrayBuffer. */
function hexToBytes(hex: string): ArrayBuffer {
  const clean = hex.length % 2 === 0 ? hex : "0" + hex;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  return bytes.buffer;
}

/** Pull audio bytes out of an HTTP response.
 *  - `audio/*` Content-Type → raw bytes.
 *  - JSON envelope → look for `data.audio` or `audio` as hex
 *    (JSON-wrapped audio providers); decode and return.
 *  - Anything else → return the raw bytes (graceful no-op; frontend will
 *    see decodeAudioData fail and surface the error). */
async function extractAudio(res: Response): Promise<ArrayBuffer> {
  const ct = res.headers.get("content-type") ?? "";
  if (ct.startsWith("audio/")) return res.arrayBuffer();
  const buf = await res.arrayBuffer();
  try {
    const json = JSON.parse(new TextDecoder().decode(buf));
    if (typeof json?.data?.audio === "string") return hexToBytes(json.data.audio);
    if (typeof json?.audio === "string") return hexToBytes(json.audio);
  } catch {
    // not JSON — fall through
  }
  return buf;
}

// ── Registry ────────────────────────────────────────────────────────────

class TTSService {
  private engines = new Map<string, TTSEngine>();

  register(e: TTSEngine) { this.engines.set(e.id, e); }
  getEngine(id: string) { return this.engines.get(id); }
  listEngines() { return [...this.engines.values()].map((e) => ({ id: e.id, displayName: e.displayName })); }

  /** Rebuild: config-driven. Registers edge (magic, no creds) plus one
   *  GenericHttpTTSEngine per TTS model in any provider. Engine ids are
   *  always the full "provider/modelId" (or "edge" for EdgeTTSEngine). */
  rebuild() {
    for (const k of [...this.engines.keys()]) this.engines.delete(k);
    const cfg = loadConfig();

    this.register(new EdgeTTSEngine());                 // id === "edge"

    for (const [providerId, provider] of Object.entries(cfg.models.providers)) {
      const ttsModels = provider.models.filter((m) => m.input.includes("tts") && m.url);
      for (const model of ttsModels) {
        const engineId = `${providerId}/${model.id}`;
        this.register(new GenericHttpTTSEngine(engineId, providerId, model.id, model.url!));
      }
    }
  }

  /** Synthesize via the given engine id. The route passes the
   *  parsed request data + the active engine id (config-driven);
   *  we forward straight to the engine, which knows how to unpack
   *  primitives + body template + substitute placeholders. */
  async synthesize(engineId: string, data: {
    text: string;
    voice: string;
    speed?: number;
    volume?: number;
    pitch?: number;
    body?: Record<string, unknown>;
  }): Promise<ArrayBuffer> {
    const resolved = this.engines.get(engineId);
    if (!resolved) throw new Error(`Unknown TTS engine: ${engineId}`);
    try {
      return await resolved.synthesize(data);
    } catch (e: any) {
      log.error(`TTS ${engineId} failed: ${e.message}`);
      throw e;
    }
  }
}

export const ttsService = new TTSService();

export async function initTTS() {
  ttsService.rebuild();
  const { onConfigChange } = await import("@/config/index.js");
  onConfigChange(() => ttsService.rebuild());
}