import { homedir } from "os";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, statSync, watchFile } from "fs";
import { LuckyConfigSchema, EmbedderProvider, VectorStoreProvider, LLMProvider, type LuckyConfig, type Provider, type Model, type Persona, type SessionPersona } from "./schemas.js";

export type { Persona, LuckyConfig, Provider, Model, SessionPersona };

const LUCKY_DIR = join(homedir(), ".lucky");
const CONFIG_PATH = join(LUCKY_DIR, "config.json");

// Config singleton — updated by loadConfig(), read directly by consumers.
// The watcher calls loadConfig() on file change, which updates this reference.
export let config: LuckyConfig = null!;
let cachedMtime = 0;

export function getLuckyDir(): string { return LUCKY_DIR; }

export function ensureLuckyDir(): void {
  if (!existsSync(LUCKY_DIR)) mkdirSync(LUCKY_DIR, { recursive: true });
}

// --- Bidirectional config file watching ---
let watcherStarted = false;
type ConfigChangeListener = (config: LuckyConfig) => void;
const configListeners: ConfigChangeListener[] = [];

/** Register a callback that fires whenever config.json changes on disk. */
export function onConfigChange(fn: ConfigChangeListener): () => void {
  configListeners.push(fn);
  return () => { const i = configListeners.indexOf(fn); if (i >= 0) configListeners.splice(i, 1); };
}

function notifyConfigListeners(config: LuckyConfig) {
  for (const fn of configListeners) fn(config);
}

function startConfigWatcher() {
  if (watcherStarted) return;
  ensureLuckyDir();
  if (!existsSync(CONFIG_PATH)) return;
  watcherStarted = true;
  watchFile(CONFIG_PATH, { interval: 2000 }, () => {
    try { const c = loadConfig(); notifyConfigListeners(c); } catch {}
  });
}

/** Build the default config with current schema shape. */
function getDefaultConfig(): LuckyConfig {
  return {
    models: {
      providers: {
        minimax: {
          baseUrl: "https://api.minimaxi.com/anthropic",
          apiKey: "your-api-key",
          api: "anthropic-messages",
          models: [
            {
              id: "MiniMax-M3",
              name: "MiniMax M3",
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 1000000,
              maxTokens: 8192,
            },
            {
              id: "speech-2.8-hd",
              name: "MiniMax Speech 2.8 HD",
              input: ["tts"],
              url: "https://api.minimaxi.com/v1/t2a_v2",
              // MiniMax T2A v2 body shape. Engine auto-injects `model`
              // and substitutes :text/:voice/:speed/:volume/:pitch from
              // the /api/v1/tts request. Response is JSON envelope with
              // data.audio (hex), handled by the engine's response extractor.
              tts: {
                text: ":text",
                stream: false,
                voice_setting: {
                  voice_id: ":voice",
                  speed: ":speed",
                  vol: ":volume",
                  pitch: ":pitch",
                },
                pronunciation_dict: { tone: [] },
                audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
                subtitle_enable: false,
              },
            },
          ],
        },
      },
    },
    api: { port: 14521 },
    defaults: {
      model: { primary: "minimax/MiniMax-M3" },
      tts:   { primary: "minimax/speech-2.8-hd" },
    },
    personas: [{ sessionId: "main", name: "lucky" }],
    memory: {
      dataDir: join(LUCKY_DIR, "workspaces", "memory"),
      embedder: {
        provider: EmbedderProvider.ollama,
        model: "qwen3-embedding:0.6b",
        baseUrl: "http://127.0.0.1:11434",
        dimensions: 1024,
      },
      vectorStore: {
        provider: VectorStoreProvider.memory,
        collectionName: "lucky_memories",
      },
      llm: {
        provider: LLMProvider.ollama,
        model: "qwen3.5:4b",
        baseUrl: "http://127.0.0.1:11434",
      },
    },
  };
}

const BAK_PATH = CONFIG_PATH + ".bak";

function deepMerge<T extends Record<string, any>>(base: T, overlay: Partial<T>): T {
  const out = { ...base } as any;
  for (const key of Object.keys(overlay)) {
    const ov = (overlay as any)[key];
    if (ov === undefined) continue;
    if (ov !== null && typeof ov === "object" && !Array.isArray(ov) && typeof out[key] === "object" && out[key] !== null && !Array.isArray(out[key])) {
      out[key] = deepMerge(out[key], ov);
    } else {
      out[key] = ov;
    }
  }
  return out;
}

/** Write config with atomic backup: rename old → .bak first, then write new.
 *  If write is interrupted (force exit), .bak preserves the last known good state. */
function writeConfig(config: LuckyConfig): void {
  if (existsSync(CONFIG_PATH)) {
    try { renameSync(CONFIG_PATH, BAK_PATH); } catch {}
  }
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

/** Fill missing fields from defaults, validate, and return the complete config. */
function normalize(raw: string): LuckyConfig {
  const merged = deepMerge(getDefaultConfig(), JSON.parse(raw));
  // Ollama doesn't require a real API key, but mem0's OpenAI client won't init without one.
  if (merged.memory?.llm?.provider === "ollama" && !merged.memory.llm.apiKey) {
    merged.memory.llm.apiKey = "ollama";
  }
  return LuckyConfigSchema.parse(merged);
}

/** Load config with mtime-based hot-reload. Re-reads the file only if it changed since last read.
 *  On first load or file change: validates against schema, deep-merges with defaults to fill
 *  missing optional fields, and writes the complete config back to disk.
 *  Updates the module-level `config` export so consumers can import { config } directly. */
export function loadConfig(): LuckyConfig {
  ensureLuckyDir();

  if (!existsSync(CONFIG_PATH)) {
    const def = getDefaultConfig();
    writeConfig(def);
    config = def;
    cachedMtime = statSync(CONFIG_PATH).mtimeMs;
    startConfigWatcher();
    return def;
  }

  const mtime = statSync(CONFIG_PATH).mtimeMs;
  if (config && mtime === cachedMtime) {
    return config;
  }

  const raw = readFileSync(CONFIG_PATH, "utf-8");
  let result: LuckyConfig;
  try {
    result = normalize(raw);
  } catch (err: any) {
    console.error(`[Config] Failed to parse config.json: ${err.message}`);
    if (existsSync(BAK_PATH)) {
      try {
        const bakRaw = readFileSync(BAK_PATH, "utf-8");
        result = normalize(bakRaw);
        console.error(`[Config] Recovered from backup`);
        writeConfig(result);
        config = result;
        cachedMtime = statSync(CONFIG_PATH).mtimeMs;
        startConfigWatcher();
        return result;
      } catch (bakErr: any) {
        console.error(`[Config] Backup also corrupted: ${bakErr.message}`);
      }
    }
    console.error(`[Config] Regenerating defaults`);
    result = getDefaultConfig();
    writeConfig(result);
    config = result;
    cachedMtime = statSync(CONFIG_PATH).mtimeMs;
    startConfigWatcher();
    return result;
  }
  writeConfig(result);
  config = result;
  cachedMtime = statSync(CONFIG_PATH).mtimeMs;
  startConfigWatcher();
  return result;
}

/** Resolve the persona name for a given session from the personas array. */
export function getSessionPersona(sessionId: string): string {
  const match = loadConfig().personas?.find((p) => p.sessionId === sessionId);
  return match?.name || "lucky";
}

/** Reset the config cache — call after programmatic writes to config.json. */
export function reloadConfig(): LuckyConfig {
  config = null!;
  cachedMtime = 0;
  return loadConfig();
}

export function getApiPort(): number { return loadConfig().api.port; }

export function getProviderConfig(name: string): Provider | undefined {
  return loadConfig().models!.providers[name];
}

export function getDefaultModel(): string { return loadConfig().defaults.model.primary; }

export function getModelConfig(modelId: string): { provider: string; model: Model } | undefined {
  const config = loadConfig();
  const parts = modelId.split("/");
  const sp = parts.length === 2 ? parts[0] : null;
  const sm = parts.length === 2 ? parts[1] : modelId;
  const providers = sp ? { [sp]: config.models!.providers[sp] } : config.models!.providers;
  for (const [name, p] of Object.entries(providers)) {
    const m = p.models.find((x) => x.id === sm);
    if (m) return { provider: name, model: m };
  }
  return undefined;
}
