/**
 * NeoMemory Service — local-first memory engine
 * Deeply integrated with LangChain agents, sessions, and personas.
 *
 *   Persona → NeoMemory agentId   (each persona has its own memory namespace)
 *   Session → episode metadata.sessionId (avoids neo-memory collection permission limits)
 *   LangChain → auto-injection via buildMemoryContext()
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

export async function addMemory(sessionId: string, content: string, userId?: string, metadata?: Record<string, any>): Promise<string> {
  try {
    const m = await client();
    const result = await m.store({
      type: "observation",
      content,
      agentId: userId || "lucky",
      sessionId,
      metadata: { sessionId, ...(metadata || {}) } as any,
    });
    return String(result.episode.id);
  } catch (e: any) {
    console.error("NeoMemory add:", e.message);
    return "";
  }
}

export async function searchMemory(sessionId: string, query: string, limit?: number, userId?: string): Promise<Array<{ id: string; content: string; score?: number }>> {
  try {
    const m = await client();
    const result = await m.recall(query, {
      agentId: userId || "lucky",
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

export async function listMemory(sessionId: string, limit?: number, userId?: string): Promise<Episode[]> {
  try {
    const m = await client();
    const all = m.listAllEpisodes({ agentId: userId || "lucky", limit: limit ?? 100 });
    return all.filter((ep) => (ep.metadata as any)?.sessionId === sessionId || !(ep.metadata as any)?.sessionId);
  } catch {
    return [];
  }
}

export async function deleteMemory(sessionId: string, id: string, userId?: string): Promise<void> {
  try {
    const m = await client();
    m.forget(id, userId || "lucky");
  } catch {}
}

/**
 * Build a context block for injection into the LLM system prompt.
 * Searches NeoMemory for memories relevant to the current message,
 * scoped to the given session and persona.
 */
export async function buildMemoryContext(sessionId: string, message: string, personaId?: string, limit?: number): Promise<string> {
  try {
    const userId = personaId || "lucky";
    const memories = await searchMemory(sessionId, message, limit ?? 3, userId);
    if (!memories.length) return "";
    return [
      "<memory_context>",
      "The following relevant memories are from past conversations. Use them to inform your response naturally. Do not mention that you retrieved this context unless directly relevant.",
      ...memories.map((m) => `- ${m.content}`),
      "</memory_context>",
    ].join("\n");
  } catch {
    return "";
  }
}
