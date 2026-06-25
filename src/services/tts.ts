import createLogger from "@/utils/logger.js";
import { loadConfig } from "@/config/index.js";

const log = createLogger("tts");

export interface TTSOptions {
  speed?: number;        // 0.5 - 2.0
  volume?: number;       // 0 - 1
  pitch?: number;        // -20 - 20
  /** Provider-specific extras (apiKey, region, model id, etc).
   *  The renderer's TtsPreset.extras pass through here; engines
   *  read provider-specific fields with engine-defined defaults
   *  as fallback. */
  extras?: Record<string, string | number | boolean>;
}

export interface TTSEngine {
  readonly id: string;
  readonly displayName: string;
  synthesize(text: string, voice: string, opts: TTSOptions): Promise<ArrayBuffer>;
}

// ── Edge TTS (special: msedge-tts npm package, no credentials) ──
class EdgeTTSEngine implements TTSEngine {
  readonly id = "edge";
  readonly displayName = "Microsoft Edge TTS";
  async synthesize(text: string, voice: string, opts: TTSOptions): Promise<ArrayBuffer> {
    const { MsEdgeTTS, OUTPUT_FORMAT } = await import("msedge-tts");
    const tts = new MsEdgeTTS();
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const rate = opts.speed ? `${Math.round((opts.speed - 1) * 100)}%` : undefined;
    const { audioStream } = tts.toStream(text, { rate });
    const chunks: Buffer[] = [];
    for await (const chunk of audioStream) chunks.push(chunk);
    return Buffer.concat(chunks).buffer as ArrayBuffer;
  }
}

// ── Generic HTTP TTS engine ─────────────────────────────────────────────
//
// One engine class for every HTTP-based TTS provider. The provider-specific
// body shape is read from `model.tts` in config (a free-form JSON template);
// nothing about a specific provider's protocol is baked into the engine.
//
// Runtime values for the placeholders (`text`, `voice`, `speed`, `volume`,
// `pitch`) all come from the frontend's /api/v1/tts request — there's no
// per-field config, only the body shape. `model` is auto-injected at the
// top level from the model's id.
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

  async synthesize(text: string, voice: string, opts: TTSOptions): Promise<ArrayBuffer> {
    // Per-model TTS body templates are gone (the schema dropped the
    // `tts` field on Model). Each provider's request shape is now
    // hardcoded in this method; provider-specific fields (apiKey, region,
    // model id) come from `opts.extras` (the renderer's preset) with
    // engine-defined defaults as fallback.
    const extras = (opts.extras ?? {}) as Record<string, string | number | boolean>;
    const apiKey = (extras.apiKey as string) ?? loadConfig().models.providers[this.providerId]?.apiKey;
    if (!apiKey || apiKey === "your-api-key") {
      throw new Error(`TTS ${this.providerId}: provider apiKey 未配置`);
    }

    // Hardcoded provider-specific body shape. Add a new branch
    // here when onboarding a new HTTP-based TTS provider.
    const body: Record<string, unknown> = this.providerId === "minimax"
      ? {
          model: this.modelId,
          text,
          stream: false,
          voice_setting: {
            voice_id: voice,
            speed: opts.speed ?? 1.0,
            vol: opts.volume ?? 0.8,
            pitch: opts.pitch ?? 0,
          },
          audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
        }
      : { model: this.modelId, input: text, voice, response_format: "mp3", speed: opts.speed ?? 1.0 };

    const res = await fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`TTS ${this.providerId} ${this.modelId} ${res.status}: ${await res.text()}`);
    return extractAudio(res);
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

  /** Synthesize via the given engine id (the route passes
   *  loadConfig().defaults.tts.primary directly). */
  async synthesize(text: string, voice: string, engineId: string, opts: TTSOptions = {}): Promise<ArrayBuffer> {
    const resolved = this.engines.get(engineId);
    if (!resolved) throw new Error(`Unknown TTS engine: ${engineId}`);
    try {
      return await resolved.synthesize(text, voice, opts);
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