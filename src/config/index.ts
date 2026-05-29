import { homedir } from "os";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { LuckyConfigSchema, type LuckyConfig, type Provider, type Model, type Persona, DEFAULT_PERSONA, DEFAULT_KNOWLEDGE } from "./schema.js";

export type { Persona, LuckyConfig, Provider, Model };
export { DEFAULT_PERSONA, DEFAULT_KNOWLEDGE };

const LUCKY_DIR = join(homedir(), ".lucky");
const CONFIG_PATH = join(LUCKY_DIR, "config.json");

export function getLuckyDir(): string { return LUCKY_DIR; }

export function ensureLuckyDir(): void {
  if (!existsSync(LUCKY_DIR)) mkdirSync(LUCKY_DIR, { recursive: true });
}

export function loadConfig(): LuckyConfig {
  ensureLuckyDir();
  if (!existsSync(CONFIG_PATH)) {
    const def: LuckyConfig = {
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
                cost: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0
                },
                contextWindow: 200000,
                maxTokens: 8192
              }
            ],
          },
        },
      },
      api: { port: 14521 },
      defaults: { model: { primary: "minimax/MiniMax-M2.7" }, persona: "lucky" },
      mem0: { apiKey: "LUCKY-MEM0", host: "https://api.mem0.ai" },
    };
    writeFileSync(CONFIG_PATH, JSON.stringify(def, null, 2));
    return def;
  }
  const raw = readFileSync(CONFIG_PATH, "utf-8");
  return LuckyConfigSchema.parse(JSON.parse(raw));
}

export function getApiPort(): number { return loadConfig().api.port; }

export function getProviderConfig(name: string): Provider | undefined {
  return loadConfig().models!.providers[name];
}

export function getDefaultModel(): string { return loadConfig().defaults?.model?.primary || ""; }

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
