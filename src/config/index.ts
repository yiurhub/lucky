import { homedir } from "os";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { LuckyConfigSchema, type LuckyConfig, type Provider, type Model, type Persona, type KnowledgeBase } from "./schema.js";

// Re-export types for services
export type { Persona, KnowledgeBase, LuckyConfig, Provider, Model };

const LUCKY_DIR = join(homedir(), ".lucky");
const CONFIG_PATH = join(LUCKY_DIR, "config.json");

export function getLuckyDir(): string {
  return LUCKY_DIR;
}

export function ensureLuckyDir(): void {
  if (!existsSync(LUCKY_DIR)) {
    mkdirSync(LUCKY_DIR, { recursive: true });
  }
}

export function loadConfig(): LuckyConfig {
  ensureLuckyDir();

  if (!existsSync(CONFIG_PATH)) {
    const defaultConfig: LuckyConfig = {
      models: {
        default: "minimax/MiniMax-M2.7",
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
      personas: [],
      knowledge_bases: [],
    };
    writeFileSync(CONFIG_PATH, JSON.stringify(defaultConfig, null, 2));
    return defaultConfig;
  }

  const raw = readFileSync(CONFIG_PATH, "utf-8");
  const parsed = JSON.parse(raw);
  return LuckyConfigSchema.parse(parsed);
}

export function getApiPort(): number {
  const config = loadConfig();
  return config.api.port;
}

export function getProviderConfig(name: string): Provider | undefined {
  const config = loadConfig();
  return config.models.providers[name];
}

/** Map provider api field to multi-llm-ts engine name */
export function getEngineType(providerName: string): string {
  const provider = getProviderConfig(providerName);
  if (!provider) return "anthropic";
  // multi-llm-ts uses short names: anthropic, openai
  const api = provider.api;
  if (api.startsWith("anthropic")) return "anthropic";
  if (api.startsWith("openai")) return "openai";
  return api;
}

export function getDefaultModel(): string {
  const config = loadConfig();
  return config.models.default;
}

export function getModelConfig(modelId: string): { provider: string; model: Model } | undefined {
  const config = loadConfig();

  // Handle provider/modelId format (e.g., "minimax/MiniMax-M2.7")
  const parts = modelId.split("/");
  let searchProvider: string | null = null;
  let searchModelId: string;

  if (parts.length === 2) {
    searchProvider = parts[0];
    searchModelId = parts[1];
  } else {
    searchModelId = modelId;
  }

  const providers = searchProvider
    ? { [searchProvider]: config.models.providers[searchProvider] }
    : config.models.providers;

  for (const [providerName, provider] of Object.entries(providers)) {
    const model = provider.models.find((m) => m.id === searchModelId);
    if (model) {
      return { provider: providerName, model };
    }
  }
  return undefined;
}

export function getPersonas(): Persona[] {
  const config = loadConfig();
  return config.personas || [];
}

export function getPersona(id: string): Persona | undefined {
  const personas = getPersonas();
  return personas.find(p => p.id === id);
}

export function getKnowledgeBases(): KnowledgeBase[] {
  const config = loadConfig();
  return config.knowledge_bases || [];
}

export function getKnowledgeBase(id: string): KnowledgeBase | undefined {
  const kbs = getKnowledgeBases();
  return kbs.find(kb => kb.id === id);
}

// Sandbox always enabled - E2B API key from environment only
export function getE2bApiKey(): string | undefined {
  return process.env.E2B_API_KEY;
}