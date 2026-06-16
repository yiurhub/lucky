import { z } from "zod";

// ── Model definition (single schema, discriminated by `input` array contents) ──
//   LLM entries: input: ["text"]
//   TTS entries: input: ["tts"]
// LLM-specific fields (cost / contextWindow / maxTokens) are optional and
//   TTS entries simply don't provide them.
const ModelSchema = z.object({
  /** Config identifier, e.g. "MiniMax-M2.7" or "speech-2.5-hd-preview" */
  id: z.string(),
  /** Display name */
  name: z.string(),
  /** Supported input kinds (the array shape allows future extension like ["text","image"]) */
  input: z.array(z.enum(["text", "tts"])),
  /** Per-token cost in USD (LLM only) */
  cost: z
    .object({
      input: z.number(),
      output: z.number(),
      cacheRead: z.number(),
      cacheWrite: z.number(),
    })
    .optional(),
  /** Max context window in tokens (LLM only) */
  contextWindow: z.number().optional(),
  /** Max output tokens (LLM only) */
  maxTokens: z.number().optional(),
  /** TTS HTTP URL (TTS only) */
  url: z.string().optional(),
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
  voice: z.string().optional(),
  /**
   * Path to the Live2D model, relative to ~/.lucky/live2d/.
   * Example: 'lucky/model' → the .model3.json lives under
   *          ~/.lucky/live2d/lucky/model/
   * Consumed by the lucky-live2d desktop pet.
   */
  live2d_model: z.string().optional(),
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
  provider: z.nativeEnum(EmbedderProvider),
  /** Model name, e.g. "qwen3-embedding:0.6b" */
  model: z.string(),
  /** API base URL */
  baseUrl: z.string(),
  apiKey: z.string().optional(),
  /** Embedding vector dimension */
  dimensions: z.number(),
});

const vectorStoreSchema = z.object({
  provider: z.nativeEnum(VectorStoreProvider),
  /** Collection/table name for vector data */
  collectionName: z.string().optional(),
});

const llmSchema = z.object({
  provider: z.nativeEnum(LLMProvider),
  /** Model name, e.g. "qwen3:0.6b" */
  model: z.string(),
  /** API base URL */
  baseUrl: z.string(),
  apiKey: z.string().optional(),
});

// ── Top-level config ──
export const LuckyConfigSchema = z.object({
  /** LLM provider definitions */
  models: z.object({
    providers: z.record(z.string(), ProviderSchema),
  }),
  /** REST / WebSocket server config */
  api: z.object({ port: z.number() }),
  /** Default selections (LLM model + active TTS engine/model) */
  defaults: z.object({
    model: z.object({ primary: z.string() }),
    /** TTS selection in "provider/model" format */
    tts: z.object({ primary: z.string() }),
  }),
  /** Session → persona mappings */
  personas: z.array(SessionPersonaSchema).default([]),
  /** Memory service (mem0 OSS) config. Omitting it uses built-in defaults. */
  memory: z.object({
    /** Data directory for vector DB + history DB files */
    dataDir: z.string(),
    /** Embedding model config */
    embedder: embedderSchema,
    /** Vector store backend */
    vectorStore: vectorStoreSchema,
    /** LLM for fact extraction during memory.add() */
    llm: llmSchema,
    /** Custom instructions appended to the fact-extraction prompt */
    customInstructions: z.string().optional(),
  }),
});

export type LuckyConfig = z.infer<typeof LuckyConfigSchema>;
export type Model = z.infer<typeof ModelSchema>;
export type Provider = z.infer<typeof ProviderSchema>;
export type Persona = z.infer<typeof PersonaSchema>;
export type SessionPersona = z.infer<typeof SessionPersonaSchema>;
