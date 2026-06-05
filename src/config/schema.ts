import { z } from "zod";

// ── LLM model definition ──
const ModelSchema = z.object({
  /** Config identifier, e.g. "MiniMax-M2.7" */
  id: z.string(),
  /** Display name */
  name: z.string(),
  /** Supported input modalities */
  input: z.array(z.string()),
  /** Per-token cost in USD */
  cost: z.object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
  }),
  /** Max context window in tokens */
  contextWindow: z.number(),
  /** Max output tokens */
  maxTokens: z.number(),
});

// ── LLM provider ──
const ProviderSchema = z.object({
  /** API base URL */
  baseUrl: z.string(),
  /** API key */
  apiKey: z.string(),
  /** API protocol: "openai" | "anthropic-messages" | "ollama" */
  api: z.string(),
  /** Optional icon path */
  icon: z.string().optional(),
  /** Available models under this provider */
  models: z.array(ModelSchema),
});

// ── Persona / character ──
const PersonaSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** System prompt / character definition */
  character: z.string(),
  backstory: z.string(),
  traits: z.array(z.string()),
  live2d_model: z.string().optional(),
  voice: z.string().optional(),
});

// ── Session → persona binding ──
const SessionPersonaSchema = z.object({
  /** Session ID */
  sessionId: z.string(),
  /** Persona name to use for this session */
  name: z.string(),
});

// ── Memory provider enums ──

/** Supported embedding providers for mem0 */
export enum EmbedderProvider {
  ollama = "ollama",
  openai = "openai",
  lmstudio = "lmstudio",
  google = "google",
}

/** Supported vector store backends for mem0 */
export enum VectorStoreProvider {
  /** Local SQLite via better-sqlite3 */
  memory = "memory",
  /** Requires running Qdrant instance */
  qdrant = "qdrant",
  /** Requires PostgreSQL + pgvector */
  pgvector = "pgvector",
  /** Requires Redis with RediSearch */
  redis = "redis",
}

/** Supported LLM providers for mem0 fact extraction */
export enum LLMProvider {
  ollama = "ollama",
  openai = "openai",
  anthropic = "anthropic",
  google = "google",
}

// ── memory section schemas ──

const embedderSchema = z.object({
  provider: z.nativeEnum(EmbedderProvider).optional(),
  /** Model name, e.g. "qwen3-embedding:0.6b" */
  model: z.string().optional(),
  /** API base URL, defaults to localhost */
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  /** Embedding vector dimension */
  dimensions: z.number().optional(),
}).optional();

const vectorStoreSchema = z.object({
  provider: z.nativeEnum(VectorStoreProvider).optional(),
  /** Collection/table name for vector data */
  collectionName: z.string().optional(),
}).optional();

const llmSchema = z.object({
  provider: z.nativeEnum(LLMProvider).optional(),
  /** Model name, e.g. "qwen3:0.6b" */
  model: z.string().optional(),
  /** API base URL, defaults to localhost */
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
}).optional();

// ── Top-level config ──
export const LuckyConfigSchema = z.object({
  /** LLM provider definitions */
  models: z.object({
    providers: z.record(z.string(), ProviderSchema),
  }),
  /** REST / WebSocket server config */
  api: z.object({ port: z.number() }),
  /** Default model selection */
  defaults: z.object({
    model: z.object({ primary: z.string() }),
  }),
  /** Session → persona mappings */
  personas: z.array(SessionPersonaSchema).default([]),
  /** Memory service (mem0 OSS) config. Omitting it uses built-in defaults. */
  memory: z.object({
    /** Data directory for vector DB + history DB files */
    dataDir: z.string(),
    /** Embedding model config. Omitting uses Ollama + qwen3-embedding:0.6b locally. */
    embedder: embedderSchema,
    /** Vector store backend. Omitting uses local better-sqlite3. */
    vectorStore: vectorStoreSchema,
    /** LLM for fact extraction during memory.add(). Omitting uses Ollama + qwen3:0.6b. */
    llm: llmSchema,
    /** Custom instructions appended to the fact-extraction prompt */
    customInstructions: z.string().optional(),
  }).optional(),
});

export type LuckyConfig = z.infer<typeof LuckyConfigSchema>;
export type Model = z.infer<typeof ModelSchema>;
export type Provider = z.infer<typeof ProviderSchema>;
export type Persona = z.infer<typeof PersonaSchema>;
export type SessionPersona = z.infer<typeof SessionPersonaSchema>;
