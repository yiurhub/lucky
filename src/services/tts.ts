import createLogger from "@/utils/logger.js";
import { loadConfig } from "@/config/index.js";

const log = createLogger("tts");

export interface TTSOptions {
  speed?: number;        // 0.5 - 2.0
  volume?: number;       // 0 - 1
  pitch?: number;        // -20 - 20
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

// ── Generic HTTP TTS (handles all HTTP-based providers: minimax, openai, etc.) ──
class GenericHttpTTSEngine implements TTSEngine {
  constructor(
    readonly id: string,
    private cfg: { url: string; model: string },
  ) {}
  get displayName() { return this.id; }

  async synthesize(text: string, voice: string, opts: TTSOptions): Promise<ArrayBuffer> {
    // apiKey always read fresh from parent provider config (no caching, no rebuild on key rotation)
    const apiKey = loadConfig().models.providers[this.id]?.apiKey;
    if (!apiKey || apiKey === "your-api-key") {
      throw new Error(`TTS ${this.id}: provider apiKey 未配置`);
    }
    const res = await fetch(this.cfg.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: this.cfg.model,
        text,
        stream: false,
        voice_setting: {
          voice_id: voice,
          speed: opts.speed  ?? 1.0,
          vol:   opts.volume ?? 0.8,
          pitch: opts.pitch  ?? 0,
        },
        pronunciation_dict: { tone: [] },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
        subtitle_enable: false,
      }),
    });
    if (!res.ok) throw new Error(`TTS ${this.id} ${res.status}: ${await res.text()}`);
    const json: any = await res.json();
    const hex: string | undefined = json.data?.audio;
    if (!hex) throw new Error(`TTS ${this.id}: no audio in response`);
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
    return bytes.buffer;
  }
}

class TTSService {
  private engines = new Map<string, TTSEngine>();
  register(e: TTSEngine) { this.engines.set(e.id, e); }
  getEngine(id: string) { return this.engines.get(id); }
  listEngines() { return [...this.engines.values()].map(e => ({ id: e.id, displayName: e.displayName })); }
  async synthesize(text: string, voice: string, engineId: string, opts: TTSOptions = {}): Promise<ArrayBuffer> {
    const engine = this.engines.get(engineId);
    if (!engine) throw new Error(`Unknown TTS engine: ${engineId}`);
    try { return await engine.synthesize(text, voice, opts); }
    catch (e: any) { log.error(`TTS ${engineId} failed: ${e.message}`); throw e; }
  }

  /** Rebuild: fully config-driven; only hardcoded constant is the edge protocol name. */
  rebuild() {
    for (const k of [...this.engines.keys()]) this.engines.delete(k);
    const cfg = loadConfig();
    const [provider, modelId] = cfg.defaults.tts.primary.split("/");
    if (!provider || !modelId) { log.warn("TTS: defaults.tts.primary 未配置"); return; }

    // edge is a special protocol: no provider config needed
    if (provider === "edge") {
      this.register(new EdgeTTSEngine());
      log.info(`TTS active: ${cfg.defaults.tts.primary}`);
      return;
    }

    // All other providers: read url / model from config; apiKey is hot-read at synthesize time
    const providerCfg = cfg.models.providers[provider];
    const model = providerCfg?.models.find((m) => m.id === modelId && m.input.includes("tts")) as { url?: string } | undefined;
    if (!model?.url) { log.warn(`TTS: provider "${provider}" 下无 id="${modelId}" 的 TTS model（需 input 含 "tts" 且有 url）`); return; }
    if (!providerCfg?.apiKey || providerCfg.apiKey === "your-api-key") {
      log.warn(`TTS: provider "${provider}" 缺 apiKey（每次 synthesize 时也会再读一次）`);
      return;
    }

    this.register(new GenericHttpTTSEngine(provider, {
      url:   model.url,
      model: modelId,
    }));
    log.info(`TTS active: ${cfg.defaults.tts.primary}`);
  }
}

export const ttsService = new TTSService();

export async function initTTS() {
  ttsService.rebuild();
  const { onConfigChange } = await import("@/config/index.js");
  onConfigChange(() => ttsService.rebuild());
}
