import { homedir } from "os";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, statSync, watchFile } from "fs";
import { LuckyConfigSchema, type LuckyConfig, type Provider, type Model, type Persona, type SessionPersona } from "./schema.js";
import type { EmbedderProvider, VectorStoreProvider, LLMProvider } from "./schema.js";

export const MEMORY_DEFAULTS = {
  embedder: {
    provider: "ollama" as EmbedderProvider,
    model: "qwen3-embedding:0.6b",
    baseUrl: "http://127.0.0.1:11434",
    dimensions: 1024,
  },
  vectorStore: {
    provider: "memory" as VectorStoreProvider,
    collectionName: "lucky_memories",
  },
  llm: {
    provider: "ollama" as LLMProvider,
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

// Config hot-reload: cached config + mtime-based reload
let cachedConfig: LuckyConfig | null = null;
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

/** Write config with atomic backup: rename old → .bak first, then write new.
 *  If write is interrupted (force exit), .bak preserves the last known good state. */
function writeConfig(config: LuckyConfig): void {
  if (existsSync(CONFIG_PATH)) {
    try { renameSync(CONFIG_PATH, BAK_PATH); } catch {}
  }
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

/** Load config with mtime-based hot-reload. Re-reads the file only if it changed since last read. */
export function loadConfig(): LuckyConfig {
  ensureLuckyDir();

  if (!existsSync(CONFIG_PATH)) {
    const def = getDefaultConfig();
    writeFileSync(CONFIG_PATH, JSON.stringify(def, null, 2));
    cachedConfig = def;
    cachedMtime = statSync(CONFIG_PATH).mtimeMs;
    startConfigWatcher();
    return def;
  }

  const mtime = statSync(CONFIG_PATH).mtimeMs;
  if (cachedConfig && mtime === cachedMtime) {
    return cachedConfig;
  }

  const raw = readFileSync(CONFIG_PATH, "utf-8");
  let config: LuckyConfig;
  try {
    config = LuckyConfigSchema.parse(JSON.parse(raw));
  } catch (err: any) {
    // Config corrupted (e.g. force exit during write) — try restore from .bak
    console.error(`[Config] Failed to parse config.json: ${err.message}`);
    if (existsSync(BAK_PATH)) {
      try {
        const bakRaw = readFileSync(BAK_PATH, "utf-8");
        config = LuckyConfigSchema.parse(JSON.parse(bakRaw));
        console.error(`[Config] Recovered from backup`);
        writeConfig(config);
        cachedConfig = config;
        cachedMtime = statSync(CONFIG_PATH).mtimeMs;
        startConfigWatcher();
        return config;
      } catch (bakErr: any) {
        console.error(`[Config] Backup also corrupted: ${bakErr.message}`);
      }
    }
    // Both failed — regenerate from defaults
    console.error(`[Config] Regenerating defaults`);
    const def = getDefaultConfig();
    writeConfig(def);
    cachedConfig = def;
    cachedMtime = statSync(CONFIG_PATH).mtimeMs;
    startConfigWatcher();
    return def;
  }
  // Normalize and write back, with backup-before-write
  writeConfig(config);
  cachedConfig = config;
  cachedMtime = statSync(CONFIG_PATH).mtimeMs;
  startConfigWatcher();
  return config;
}

/** Resolve the persona name for a given session from the personas array. */
export function getSessionPersona(sessionId: string): string {
  const config = loadConfig();
  const match = config.personas?.find((p) => p.sessionId === sessionId);
  return match?.name || "lucky";
}

/** Reset the config cache — call after programmatic writes to config.json. */
export function reloadConfig(): LuckyConfig {
  cachedConfig = null;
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
