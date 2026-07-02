import createLogger from "@/utils/logger.js";
import { getEffectiveProviders } from "@/services/providers.js";
import { drainWithCap } from "@/services/stream.js";

const log = createLogger("tts");

export interface TTSEngine {
  readonly id: string;
  readonly displayName: string;
  /** Per-engine HTTP endpoint. Edge has none; GenericHttp carries it. */
  readonly url?: string;
  synthesize(data: TTSRequest): Promise<ArrayBuffer>;
}

/** The /api/v1/tts request body. The route hands the parsed data
 *  straight through to the engine. The index signature carries the
 *  renderer's preset extras (voice_setting, audio_setting, …) through
 *  to the provider — the engine spreads the whole object. */
export type TTSRequest = {
  text: string;
  voice: string;
  speed?: number;
  volume?: number;
  pitch?: number;
  [key: string]: unknown;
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
    // msedge-tts returns a web ReadableStream; the helper expects a Node
    // Readable (its `?.on("data")` listener shape is identical though).
    const { chunks } = drainWithCap(audioStream as unknown as Parameters<typeof drainWithCap>[0], Number.MAX_SAFE_INTEGER);
    return Buffer.concat(chunks).buffer as ArrayBuffer;
  }
}

// ── Generic HTTP TTS engine ─────────────────────────────────────────────
//
// One engine class for every HTTP-based TTS provider. The body sent
// to the provider is built from the request primitives; `model` is
// auto-injected at the top level from the model's id (config-driven,
// not a user preference). Backend supplies no default body — the
// renderer is the source of truth for the provider request shape.
//
// Response extraction inspects the response's Content-Type:
//   - `audio/*` → raw bytes (OpenAI / ElevenLabs / most modern TTS APIs)
//   - JSON      → look for `data.audio` or `audio` as hex
//                 (JSON-wrapped audio providers)
class GenericHttpTTSEngine implements TTSEngine {
  readonly displayName: string;
  readonly url: string;

  constructor(
    readonly id: string,
    private providerId: string,
    private modelId: string,
    url: string,
  ) {
    this.displayName = `${providerId}/${modelId}`;
    this.url = url;
  }

  async synthesize(data: TTSRequest): Promise<ArrayBuffer> {
    const provider = getEffectiveProviders()[this.providerId];
    // apiKey is config (NOT a request field). The renderer doesn't
    // ship credentials — backend config owns them.
    const apiKey = provider?.apiKey;
    if (!apiKey || apiKey === "your-api-key") {
      throw new Error(`TTS ${this.providerId}: provider apiKey 未配置 (请在 ~/.lucky/config.json 里设置)`);
    }

    const body: Record<string, unknown> = { ...data };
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

// ── Helpers ─────────────────────────────────────────────────────────────

/** Hex string → ArrayBuffer. */
function hexToBytes(hex: string): ArrayBuffer {
  const clean = hex.length % 2 === 0 ? hex : "0" + hex;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  return bytes.buffer;
}

/** Pull audio bytes out of an HTTP response.
 *  - `audio/*` Content-Type → raw bytes.
 *  - JSON envelope → walk common provider shapes for the hex audio
 *    payload and decode it. Some providers double-wrap the audio
 *    field (`data.data.audio`); others keep it flatter (`data.audio`,
 *    top-level `audio`). `pickAudio` probes each in turn.
 *  - Anything else → return the raw bytes (graceful no-op; frontend
 *    will see decodeAudioData fail and surface the error). */
async function extractAudio(res: Response): Promise<ArrayBuffer> {
  const ct = res.headers.get("content-type") ?? "";
  if (ct.startsWith("audio/")) return res.arrayBuffer();
  const buf = await res.arrayBuffer();
  try {
    const json = JSON.parse(new TextDecoder().decode(buf)) as Record<string, unknown>;
    const audio = pickAudio(json);
    if (typeof audio === "string") return hexToBytes(audio);
  } catch {
    // not JSON — fall through
  }
  return buf;
}

/** Walk the most common JSON envelope shapes for a hex audio field.
 *  Returned as a string so the caller can pass it to hexToBytes. */
function pickAudio(json: Record<string, unknown>): unknown {
  // Doubly-nested envelope: { data: { data: { audio } } }
  const outer = json.data as Record<string, unknown> | undefined;
  if (outer && typeof outer === "object") {
    const inner = outer.data as Record<string, unknown> | undefined;
    if (inner && typeof inner === "object" && typeof inner.audio === "string") return inner.audio;
    if (typeof outer.audio === "string") return outer.audio;
  }
  // Flat envelope: { audio: "<hex>" }
  if (typeof json.audio === "string") return json.audio;
  return undefined;
}

// ── Registry ────────────────────────────────────────────────────────────

class TTSService {
  private engines = new Map<string, TTSEngine>();

  register(e: TTSEngine) { this.engines.set(e.id, e); }
  getEngine(id: string) { return this.engines.get(id); }
  listEngines() {
    return [...this.engines.values()].map((e) => {
      const slash = e.id.indexOf("/");
      const providerId = slash > 0 ? e.id.slice(0, slash) : e.id;
      return { id: e.id, displayName: e.displayName, providerId, modelId: slash > 0 ? e.id.slice(slash + 1) : e.id, url: e.url };
    });
  }

  /** Rebuild: config-driven. Registers edge (magic, no creds) plus one
   *  GenericHttpTTSEngine per TTS model in any provider (seed + local).
   *  Engine ids are always the full "provider/modelId" (or "edge"). */
  rebuild() {
    for (const k of [...this.engines.keys()]) this.engines.delete(k);

    this.register(new EdgeTTSEngine());                 // id === "edge"

    for (const [providerId, provider] of Object.entries(getEffectiveProviders())) {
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
   *  primitives + the pre-substituted body. */
  async synthesize(engineId: string, data: TTSRequest): Promise<ArrayBuffer> {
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