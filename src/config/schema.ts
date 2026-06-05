import { z } from "zod";

const ModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  input: z.array(z.string()),
  cost: z.object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
  }),
  contextWindow: z.number(),
  maxTokens: z.number(),
});

const ProviderSchema = z.object({
  baseUrl: z.string(),
  apiKey: z.string(),
  api: z.string(),
  icon: z.string().optional(),
  models: z.array(ModelSchema),
});

const PersonaSchema = z.object({
  id: z.string(),
  name: z.string(),
  character: z.string(),
  backstory: z.string(),
  traits: z.array(z.string()),
  live2d_model: z.string().optional(),
  voice: z.string().optional(),
});

const SessionPersonaSchema = z.object({
  sessionId: z.string(),
  name: z.string(),
});

// ── Memory provider enums ──
export const EmbedderProvider = ["ollama", "openai", "lmstudio", "google"] as const;
export type EmbedderProvider = (typeof EmbedderProvider)[number];

export const VectorStoreProvider = ["memory", "qdrant", "pgvector", "redis"] as const;
export type VectorStoreProvider = (typeof VectorStoreProvider)[number];

export const LLMProvider = ["ollama", "openai", "anthropic", "google"] as const;
export type LLMProvider = (typeof LLMProvider)[number];

const embedderSchema = z.object({
  provider: z.enum(EmbedderProvider).optional(),
  model: z.string().optional(),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  dimensions: z.number().optional(),
}).optional();

const vectorStoreSchema = z.object({
  provider: z.enum(VectorStoreProvider).optional(),
  collectionName: z.string().optional(),
}).optional();

const llmSchema = z.object({
  provider: z.enum(LLMProvider).optional(),
  model: z.string().optional(),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
}).optional();

// ── Top-level config ──
export const LuckyConfigSchema = z.object({
  models: z.object({
    providers: z.record(z.string(), ProviderSchema),
  }),
  api: z.object({ port: z.number() }),
  defaults: z.object({
    model: z.object({ primary: z.string() }),
  }),
  personas: z.array(SessionPersonaSchema).default([]),
  memory: z.object({
    dataDir: z.string(),
    embedder: embedderSchema,
    vectorStore: vectorStoreSchema,
    llm: llmSchema,
    customInstructions: z.string().optional(),
  }).optional(),
});

export type LuckyConfig = z.infer<typeof LuckyConfigSchema>;
export type Model = z.infer<typeof ModelSchema>;
export type Provider = z.infer<typeof ProviderSchema>;
export type Persona = z.infer<typeof PersonaSchema>;
export type SessionPersona = z.infer<typeof SessionPersonaSchema>;

