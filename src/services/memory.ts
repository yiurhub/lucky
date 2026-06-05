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
import logger from "@/utils/logger.js";

const log = logger("memory");

let mem: NeoMemory;
let ready = false;

async function client(): Promise<NeoMemory> {
  if (!ready) {
    const cfg = loadConfig();
    const dataDir = cfg.neoMemory?.dataDir || `${getLuckyDir()}/workspaces/memory`;
    const embedding = cfg.neoMemory?.embeddingProvider || "noop";
    mem = await NeoMemory.create({
      dataDir,
      storage: { type: "sqlite", path: join(dataDir, "neo-memory.db") },
      embedding: {
        provider: embedding,
        model: cfg.neoMemory?.embeddingModel,
        baseUrl: cfg.neoMemory?.embeddingBaseUrl,
        apiKey: cfg.neoMemory?.embeddingApiKey,
        dimensions: cfg.neoMemory?.embeddingDimensions,
      },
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
    log.error("addMemory failed: %s", e.message);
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
  } catch (e: any) {
    log.error("searchMemory failed: %s", e.message);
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
  } catch (e: any) {
    log.error("listMemory failed: %s", e.message);
    return [];
  }
}

/**
 * Delete an episode. The session agent must own the episode's collection.
 */
export async function deleteMemory(sessionId: string, id: string): Promise<boolean> {
  try {
    const m = await client();
    return m.forget(id, sessionId);
  } catch (e: any) {
    log.error("deleteMemory failed: %s", e.message);
    return false;
  }
}

/**
 * Update a memory episode. Since NeoMemory episodes are immutable,
 * this soft-deletes the old episode and stores a new one.
 */
export async function updateMemory(sessionId: string, id: string, content: string, metadata?: Record<string, any>): Promise<string> {
  try {
    const m = await client();
    const deleted = m.forget(id, sessionId);
    if (!deleted) {
      log.warn("updateMemory: episode %s not found or already deleted", id);
    }
    const result = await m.store({
      type: "observation",
      content,
      agentId: sessionId,
      sessionId,
      metadata: { ...metadata, replaces: id },
    });
    return String(result.episode.id);
  } catch (e: any) {
    log.error("updateMemory failed: %s", e.message);
    return "";
  }
}

/**
 * Build memory context for LangChain system prompt injection.
 * Delegates entirely to neo-memory's built-in context builder (XML format,
 * dedup, token truncation, confidence scoring) — no custom formatting.
 */
export async function buildMemoryContext(sessionId: string, message: string, limit?: number): Promise<string> {
  try {
    const m = await client();
    const ctx = await m.buildContext(message, {
      agentId: sessionId,
      topK: limit ?? 3,
      format: "xml",
    });
    return ctx.text;
  } catch (e: any) {
    log.error("buildMemoryContext failed: %s", e.message);
    return "";
  }
}
