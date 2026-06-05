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

export const LuckyConfigSchema = z.object({
  models: z.object({
    providers: z.record(z.string(), ProviderSchema),
  }),
  api: z.object({ port: z.number() }),
  defaults: z.object({
    model: z.object({ primary: z.string() }),
  }),
  personas: z.array(SessionPersonaSchema).default([]),
  neoMemory: z.object({
    dataDir: z.string(),
    embeddingProvider: z.enum(["noop", "ollama", "openai"]),
    embeddingModel: z.string().optional(),
    embeddingBaseUrl: z.string().optional(),
    embeddingApiKey: z.string().optional(),
    embeddingDimensions: z.number().optional(),
    extractionProvider: z.enum(["rule", "llm"]),
  }),
});

export type LuckyConfig = z.infer<typeof LuckyConfigSchema>;
export type Model = z.infer<typeof ModelSchema>;
export type Provider = z.infer<typeof ProviderSchema>;
export type Persona = z.infer<typeof PersonaSchema>;
export type SessionPersona = z.infer<typeof SessionPersonaSchema>;

