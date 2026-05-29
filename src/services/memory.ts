/**
 * NeoMemory Service — local-first memory engine
 * Deeply integrated with LangChain | LangGraph | Session isolation.
 *
 *   Session → NeoMemory agentId  (native scoping: each session is its own agent)
 *   Persona → episode metadata   (persona info stored in metadata for filtering)
 *   LangChain → auto-injection via buildMemoryContext()
 *   LangGraph → memory tools extract session from RunnableConfig
 */
import { NeoMemory } from "neo-memory";
import type { Episode } from "neo-memory";
import { loadConfig, getLuckyDir } from "@/config/index.js";
import { join } from "path";

let mem: NeoMemory;
let ready = false;

async function client(): Promise<NeoMemory> {
  if (!ready) {
    const cfg = loadConfig();
    const dataDir = cfg.neoMemory?.dataDir || `${getLuckyDir()}/workspaces/memory`;
    mem = await NeoMemory.create({
      dataDir,
      storage: { type: "sqlite", path: join(dataDir, "neo-memory.db") },
      embedding: { provider: cfg.neoMemory?.embeddingProvider || "noop" },
      extraction: { provider: cfg.neoMemory?.extractionProvider || "rule" },
      tenantId: "lucky",
      permissions: {
        agents: {
          lucky: { role: "coordinator" },
        },
      },
    });
    ready = true;
  }
  return mem;
}

export async function initMemory(): Promise<void> {
  await client();
}

/**
 * Add a memory episode scoped to sessionId.
 * agentId = sessionId → neo-memory natively isolates by session.
 * persona is stored in metadata for filtering.
 */
export async function addMemory(sessionId: string, content: string, metadata?: Record<string, any>): Promise<string> {
  try {
    const m = await client();
    const result = await m.store({
      type: "observation",
      content,
      agentId: sessionId,
      sessionId,
      metadata: metadata as any,
    });
    return String(result.episode.id);
  } catch (e: any) {
    console.error("NeoMemory add:", e.message);
    return "";
  }
}

/**
 * Search memories — natively scoped to sessionId via agentId.
 */
export async function searchMemory(sessionId: string, query: string, limit?: number): Promise<Array<{ id: string; content: string; score?: number }>> {
  try {
    const m = await client();
    const result = await m.recall(query, {
      agentId: sessionId,
      topK: limit ?? 5,
    });
    return result.items.map((item) => {
      if (item.kind === "episode") {
        return { id: item.id, content: item.content, score: item.confidence };
      }
      if (item.kind === "graph") {
        return { id: item.entityId, content: item.content, score: item.confidence };
      }
      return { id: item.field, content: String(item.value), score: item.confidence };
    });
  } catch {
    return [];
  }
}

/**
 * List all episodes for a session.
 */
export async function listMemory(sessionId: string, limit?: number): Promise<Episode[]> {
  try {
    const m = await client();
    return m.listAllEpisodes({ agentId: sessionId, limit: limit ?? 100 });
  } catch {
    return [];
  }
}

/**
 * Delete an episode. Uses coordinator agent "lucky" for permission.
 */
export async function deleteMemory(id: string): Promise<void> {
  try {
    const m = await client();
    m.forget(id, "lucky");
  } catch {}
}

/**
 * Build memory context for LangChain system prompt injection.
 * Searches memories scoped to the given session and formats for LLM context.
 */
export async function buildMemoryContext(sessionId: string, message: string, limit?: number): Promise<string> {
  try {
    const memories = await searchMemory(sessionId, message, limit ?? 3);
    if (!memories.length) return "";
    return [
      "<memory_context>",
      "These relevant memories are from past conversations in this session. Use them to inform your response naturally. Do not mention that you retrieved this context unless directly relevant.",
      ...memories.map((m) => `- ${m.content}`),
      "</memory_context>",
    ].join("\n");
  } catch {
    return "";
  }
}
