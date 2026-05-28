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

const KnowledgeBaseSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["markdown", "txt", "json", "pdf", "doc"]),
  path: z.string(),
});

const MCPToolsSchema = z.object({
  memory_search: z.boolean().optional().default(true),
  memory_add: z.boolean().optional().default(true),
  file_write: z.boolean().optional().default(true),
  file_read: z.boolean().optional().default(true),
  git_commit: z.boolean().optional().default(true),
  git_log: z.boolean().optional().default(true),
  cron_list: z.boolean().optional().default(true),
  cron_add: z.boolean().optional().default(true),
  skill_list: z.boolean().optional().default(true),
}).optional();

const MCPSchema = z.object({
  tools: MCPToolsSchema,
}).optional();

export const LuckyConfigSchema = z.object({
  models: z.object({
    default: z.string(),
    providers: z.record(z.string(), ProviderSchema),
  }),
  api: z.object({
    port: z.number(),
  }),
  personas: z.array(PersonaSchema).optional().default([]),
  knowledge_bases: z.array(KnowledgeBaseSchema).optional().default([]),
  mcp: MCPSchema,
});

export type LuckyConfig = z.infer<typeof LuckyConfigSchema>;
export type Model = z.infer<typeof ModelSchema>;
export type Provider = z.infer<typeof ProviderSchema>;
export type Persona = z.infer<typeof PersonaSchema>;
export type KnowledgeBase = z.infer<typeof KnowledgeBaseSchema>;