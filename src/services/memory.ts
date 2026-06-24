/**
 * Memory Service — mem0ai OSS backend
 */
import { Memory } from "mem0ai/oss";
import type { MemoryConfig, SearchResult, MemoryItem } from "mem0ai/oss";
import { existsSync, mkdirSync } from "fs";
import { config, loadConfig } from "@/config/index.js";
import { join } from "path";
import logger from "@/utils/logger.js";

const log = logger("memory");

let mem: Memory;
let ready = false;

function buildConfig(): Partial<MemoryConfig> {
  const m = config.memory;
  return {
    embedder: {
      provider: m.embedder.provider,
      config: {
        model: m.embedder.model,
        baseURL: m.embedder.baseUrl,
        apiKey: m.embedder.apiKey,
        embeddingDims: m.embedder.dimensions,
      },
    },
    vectorStore: {
      provider: m.vectorStore.provider,
      config: {
        dbPath: join(m.dataDir, "mem0-vectors.db"),
        collectionName: m.vectorStore.collectionName,
        dimension: m.embedder.dimensions,
      },
    },
    llm: {
      provider: m.llm.provider,
      config: {
        model: m.llm.model,
        baseURL: m.llm.baseUrl,
        apiKey: m.llm.apiKey,
      },
    },
    historyDbPath: join(m.dataDir, "mem0-history.db"),
  };
}

async function client(): Promise<Memory> {
  // The CLI subcommands reach the memory service directly (e.g. `lucky
  // memory list`), without initCoreServices() — so config is never loaded
  // and `config.memory` below would be null. Mirror initMemory()'s guard
  // so every entry point (CLI / API / TUI) is self-sufficient.
  if (!config) loadConfig();
  if (!ready) {
    mem = new Memory(buildConfig());
    const rawGenerate = (mem as any).llm.generateResponse.bind((mem as any).llm);
    (mem as any).llm.generateResponse = async function (messages: any[], format?: any) {
      const ci = config.memory.customInstructions;
      const cleanSystem = `You are a precise memory extraction system.
Extract ONLY facts explicitly stated in the "New Messages" section.
- NEVER fabricate or infer. Only use information present in the input.
- Create separate entries for each distinct fact.
- If no new facts, return empty array.
- Output ONLY valid JSON: { "memory": [{"id":"0","text":"fact"},{"id":"1","text":"another"}] }` +
        (ci ? `\n\n## Custom Instructions\n${ci}` : "");
      // Drop the {type:"json_object"} format hint — with `format: "json"`
      // and a long Chinese prompt, qwen3.5:4b sometimes returns an empty
      // `content` field instead of a parseable JSON object. The override
      // already enforces JSON.parse below, so we don't need the structured
      // output hint to succeed.
      // Drop the {type:"json_object"} format hint — with `format: "json"`
      // and a long Chinese prompt, qwen3.5:4b sometimes returns an empty
      // `content` field instead of a parseable JSON object. The override
      // already enforces JSON.parse below, so we don't need the structured
      // output hint to succeed.
      const result = await rawGenerate(
        messages[0]?.role === "system" ? [{ role: "system", content: cleanSystem }, ...messages.slice(1)] : messages,
        undefined,
      );
      if (typeof result !== "string" || !result.trim()) {
        return JSON.stringify({ memory: [] });
      }
      try {
        const parsed = JSON.parse(result);
        if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.memory)) {
          return JSON.stringify({ memory: [] });
        }
        return result;
      } catch {
        return JSON.stringify({ memory: [] });
      }
    };
    ready = true;
  }
  return mem;
}

async function ensureOllamaModel(baseUrl: string, model: string): Promise<void> {
  const tagsResp = await fetch(`${baseUrl}/api/tags`);
  if (!tagsResp.ok) throw new Error(`Cannot reach Ollama at ${baseUrl}`);
  const tags: { models?: Array<{ name: string }> } = await tagsResp.json() as any;
  const names = new Set((tags.models ?? []).map((m) => m.name));
  if (names.has(model) || names.has(model + ":latest") || [...names].some((n) => n.startsWith(model + ":"))) return;
  log.info("Pulling Ollama model %s — this may take a while...", model);
  const pullResp = await fetch(`${baseUrl}/api/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: false }),
  });
  if (!pullResp.ok) {
    const err = await pullResp.text().catch(() => "");
    throw new Error(`Failed to pull ${model}: ${pullResp.status} ${err}`);
  }
  log.info("Model %s pulled successfully", model);
}

async function ensureOllamaSetup(): Promise<void> {
  const m = config.memory;
  const tasks: Promise<void>[] = [];
  if (m.embedder.provider === "ollama") tasks.push(ensureOllamaModel(m.embedder.baseUrl, m.embedder.model));
  if (m.llm.provider === "ollama") tasks.push(ensureOllamaModel(m.llm.baseUrl, m.llm.model));
  if (tasks.length > 0) await Promise.all(tasks);
}

export async function initMemory(): Promise<void> {
  if (!config) loadConfig();
  // Ensure the vector store + history db parent exists before mem0 opens
  // its .db files inside it.
  const dataDir = config.memory.dataDir;
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
  try {
    await ensureOllamaSetup();
  } catch (e: any) {
    log.error("Ollama setup failed: %s", e.message);
  }
  await client();
}

export async function addMemory(sessionId: string, content: string, metadata?: Record<string, any>): Promise<SearchResult> {
  try {
    return await (await client()).add(content, { agentId: sessionId, metadata });
  } catch (e: any) {
    log.error("addMemory failed: %s", e.message);
    return { results: [] };
  }
}

export async function searchMemory(sessionId: string, query: string, limit?: number): Promise<SearchResult> {
  try {
    return await (await client()).search(query, { topK: limit ?? 5, filters: { agent_id: sessionId } });
  } catch (e: any) {
    log.error("searchMemory failed: %s", e.message);
    return { results: [] };
  }
}

export async function getMemory(id: string): Promise<MemoryItem | null> {
  try { return await (await client()).get(id); }
  catch (e: any) { log.error("getMemory failed: %s", e.message); return null; }
}

export async function getMemoryHistory(id: string): Promise<any[]> {
  try { return await (await client()).history(id); }
  catch (e: any) { log.error("getMemoryHistory failed: %s", e.message); return []; }
}

export async function listMemory(sessionId: string, limit?: number): Promise<SearchResult> {
  try {
    return await (await client()).getAll({ topK: limit ?? 100, filters: { agent_id: sessionId } });
  } catch (e: any) { log.error("listMemory failed: %s", e.message); return { results: [] }; }
}

export async function deleteMemory(_sessionId: string, id: string): Promise<boolean> {
  try { await (await client()).delete(id); return true; }
  catch (e: any) { log.error("deleteMemory failed: %s", e.message); return false; }
}

export async function deleteAllMemories(sessionId: string): Promise<boolean> {
  try { await (await client()).deleteAll({ agentId: sessionId }); return true; }
  catch (e: any) { log.error("deleteAllMemories failed: %s", e.message); return false; }
}

export async function updateMemory(_sessionId: string, id: string, content: string, _metadata?: Record<string, any>): Promise<string> {
  try { await (await client()).update(id, content); return id; }
  catch (e: any) { log.error("updateMemory failed: %s", e.message); return ""; }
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
  } catch (e: any) { log.error("buildMemoryContext failed: %s", e.message); return ""; }
}
