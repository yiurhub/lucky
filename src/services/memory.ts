/**
 * Memory Service — mem0ai OSS backend
 * Session → mem0 agent_id filter (native scoping)
 */
import { Memory } from "mem0ai/oss";
import type { MemoryConfig, SearchResult, MemoryItem } from "mem0ai/oss";
import { loadConfig, getLuckyDir, MEMORY_DEFAULTS } from "@/config/index.js";
import { join } from "path";
import logger from "@/utils/logger.js";

const log = logger("memory");

let mem: Memory;
let ready = false;

function buildConfig(): Partial<MemoryConfig> {
  const cfg = loadConfig();
  const m = cfg.memory;
  const D = MEMORY_DEFAULTS;
  const dataDir = m?.dataDir || join(getLuckyDir(), "workspaces", "memory");
  const emb = m?.embedder ?? {};
  const vec = m?.vectorStore ?? {};
  const llm = m?.llm ?? {};

  return {
    embedder: {
      provider: emb.provider ?? D.embedder.provider,
      config: {
        model: emb.model ?? D.embedder.model,
        baseURL: emb.baseUrl ?? D.embedder.baseUrl,
        apiKey: emb.apiKey,
        embeddingDims: emb.dimensions ?? D.embedder.dimensions,
      },
    },
    vectorStore: {
      provider: vec.provider ?? D.vectorStore.provider,
      config: {
        dbPath: join(dataDir, D.files.vector),
        collectionName: vec.collectionName ?? D.vectorStore.collectionName,
        dimension: emb.dimensions ?? D.embedder.dimensions,
      },
    },
    llm: {
      provider: llm.provider ?? D.llm.provider,
      config: {
        model: llm.model ?? D.llm.model,
        baseURL: llm.baseUrl ?? D.llm.baseUrl,
        apiKey: llm.apiKey,
      },
    },
    historyDbPath: join(dataDir, D.files.history),
    customInstructions: m?.customInstructions,
  };
}

async function client(): Promise<Memory> {
  if (!ready) {
    mem = new Memory(buildConfig());
    ready = true;
  }
  return mem;
}

export async function initMemory(): Promise<void> {
  await client();
}

export async function addMemory(sessionId: string, content: string, metadata?: Record<string, any>): Promise<SearchResult> {
  try {
    const m = await client();
    return await m.add(content, { agentId: sessionId, metadata: metadata as any });
  } catch (e: any) {
    log.error("addMemory failed: %s", e.message);
    return { results: [] };
  }
}

export async function searchMemory(sessionId: string, query: string, limit?: number): Promise<SearchResult> {
  try {
    const m = await client();
    return await m.search(query, { topK: limit ?? 5, filters: { agent_id: sessionId } });
  } catch (e: any) {
    log.error("searchMemory failed: %s", e.message);
    return { results: [] };
  }
}

export async function getMemory(id: string): Promise<MemoryItem | null> {
  try {
    const m = await client();
    return await m.get(id);
  } catch (e: any) {
    log.error("getMemory failed: %s", e.message);
    return null;
  }
}

export async function getMemoryHistory(id: string): Promise<any[]> {
  try {
    const m = await client();
    return await m.history(id);
  } catch (e: any) {
    log.error("getMemoryHistory failed: %s", e.message);
    return [];
  }
}

export async function listMemory(sessionId: string, limit?: number): Promise<SearchResult> {
  try {
    const m = await client();
    return await m.getAll({ topK: limit ?? 100, filters: { agent_id: sessionId } });
  } catch (e: any) {
    log.error("listMemory failed: %s", e.message);
    return { results: [] };
  }
}

export async function deleteMemory(_sessionId: string, id: string): Promise<boolean> {
  try {
    const m = await client();
    await m.delete(id);
    return true;
  } catch (e: any) {
    log.error("deleteMemory failed: %s", e.message);
    return false;
  }
}

export async function deleteAllMemories(sessionId: string): Promise<boolean> {
  try {
    const m = await client();
    await m.deleteAll({ agentId: sessionId });
    return true;
  } catch (e: any) {
    log.error("deleteAllMemories failed: %s", e.message);
    return false;
  }
}

export async function updateMemory(_sessionId: string, id: string, content: string, _metadata?: Record<string, any>): Promise<string> {
  try {
    const m = await client();
    await m.update(id, content);
    return id;
  } catch (e: any) {
    log.error("updateMemory failed: %s", e.message);
    return "";
  }
}

export async function buildMemoryContext(sessionId: string, message: string, limit?: number): Promise<string> {
  try {
    const { results } = await searchMemory(sessionId, message, limit ?? 3);
    if (!results.length) return "";
    return [
      "<memory_context>",
      "These relevant memories are from past conversations in this session. Use them to inform your response naturally. Do not mention that you retrieved this context unless directly relevant.",
      "",
      ...results.map((m) => `- ${m.memory}`),
      "</memory_context>",
    ].join("\n");
  } catch (e: any) {
    log.error("buildMemoryContext failed: %s", e.message);
    return "";
  }
}
