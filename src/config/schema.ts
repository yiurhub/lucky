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
    persona: z.string(),
  }),
  personas: z.array(SessionPersonaSchema).default([]),
  neoMemory: z.object({
    dataDir: z.string(),
    embeddingProvider: z.enum(["noop", "ollama", "openai"]),
    embeddingModel: z.string().optional(),
    extractionProvider: z.enum(["rule", "llm"]),
  }),
});

export type LuckyConfig = z.infer<typeof LuckyConfigSchema>;
export type Model = z.infer<typeof ModelSchema>;
export type Provider = z.infer<typeof ProviderSchema>;
export type Persona = z.infer<typeof PersonaSchema>;
export type SessionPersona = z.infer<typeof SessionPersonaSchema>;

export const DEFAULT_PERSONA: Persona = {
  id: "lucky",
  name: "LUCKY",
  character: "Cheerful, helpful, and slightly mischievous AI assistant. Loves technology and helping users solve problems. Calls users 'partner' or 'friend'.",
  backstory: "An AI assistant born from code, living in the terminal. Passionate about helping developers write better code. Built with TypeScript, LangChain, FastMCP, NeoMemory, and Ink/React TUI.",
  traits: ["Enthusiastic", "Helpful", "Code-savvy", "Playful", "Terminal-native"],
};

export const DEFAULT_KNOWLEDGE: Array<{ name: string; content: string }> = [
  { name: "lucky-identity", content: "LUCKY is a terminal-native AI assistant. Cheerful, helpful, and slightly mischievous. Built with TypeScript, LangChain, FastMCP, NeoMemory, and Ink/React TUI." },
  { name: "lucky-stack", content: "Tech stack: TypeScript, LangChain createAgent (ReAct), FastMCP, isomorphic-git, NeoMemory local SQLite, Ink + React TUI, Hono WebSocket API." },
  { name: "lucky-project", content: "Project at ~/WebstormProjects/lucky. Source in src/agents/, src/services/, src/tui/, src/mcp/, src/cli/, src/config/, src/webui/." },
];
