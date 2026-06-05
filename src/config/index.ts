import { homedir } from "os";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, statSync, watchFile } from "fs";
import { LuckyConfigSchema, EmbedderProvider, VectorStoreProvider, LLMProvider, type LuckyConfig, type Provider, type Model, type Persona, type SessionPersona } from "./schema.js";

/**
 * Memory service fallback defaults.
 * These assume a local Ollama installation with:
 *   ollama pull qwen3-embedding:0.6b
 *   ollama pull qwen3:0.6b
 *
 * To use a different provider, configure `memory.embedder` and `memory.llm`
 * in config.json — user values always take precedence over these defaults.
 */
export const MEMORY_DEFAULTS = {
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
    model: "qwen3:0.6b",
    baseUrl: "http://127.0.0.1:11434",
  },
  files: {
    vector: "mem0-vectors.db",
    history: "mem0-history.db",
  },
} as const;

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
              id: "MiniMax-M2.7",
              name: "MiniMax M2.7",
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 200000,
              maxTokens: 8192,
            },
          ],
        },
      },
    },
    api: { port: 14521 },
    defaults: { model: { primary: "minimax/MiniMax-M2.7" } },
    personas: [{ sessionId: "main", name: "lucky" }],
    memory: {
      dataDir: join(LUCKY_DIR, "workspaces", "memory"),
      embedder: MEMORY_DEFAULTS.embedder,
      vectorStore: MEMORY_DEFAULTS.vectorStore,
      llm: MEMORY_DEFAULTS.llm,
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

/** Validate + fill missing fields from defaults, then write back the complete config. */
function normalize(raw: string): LuckyConfig {
  const parsed = LuckyConfigSchema.parse(JSON.parse(raw));
  return deepMerge(getDefaultConfig(), parsed);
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
    const m = p.models.find(x => x.id === sm);
    if (m) return { provider: name, model: m };
  }
  return undefined;
}
