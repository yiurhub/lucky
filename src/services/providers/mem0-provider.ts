/** Mem0Provider — default `MemoryProvider` impl, plus the mem0 CRUD /
 *  Ollama-setup helpers the rest of the codebase already calls.
 *  Class methods on `Mem0Provider` reuse the same module-level
 *  functions directly — no dynamic-import dance through `../memory.js`. */

import { Memory } from "mem0ai/oss";
import type { MemoryConfig, SearchResult, MemoryItem } from "mem0ai/oss";
import { tool } from "langchain";
import type { StructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, statSync } from "fs";
import { join } from "path";
import { loadConfig, getLuckyDir } from "@/config/index.js";
import logger, { type PhaseReporter } from "@/utils/logger.js";
import {
  MemoryProvider,
  type ProviderContext,
  type ProviderPrefetch,
  type ProviderConfigField,
} from "./memory-provider.js";
import { registerProvider } from "./memory-provider.js";
import type { MemoryItemShape, MemorySearchResult } from "./memory-types.js";
import { DEFAULT_SESSION } from "@/agents/state.js";
import { ensureNotesDir } from "@/services/memory-notes.js";

const log = logger("mem0-provider");

const sidOf = (config?: any) => config?.configurable?.sessionId || DEFAULT_SESSION;

// ── Backend config — ~/.lucky/mem0.json (sibling of config.json).

interface Mem0Config {
  embedder: { provider: "ollama" | "openai"; model: string; baseUrl: string; apiKey?: string; dimensions: number; };
  vectorStore: { provider: "memory" | "qdrant"; collectionName: string; };
  llm: { provider: string; model: string; baseUrl?: string; apiKey?: string; };
  customInstructions?: string;
}

const DEFAULTS: Mem0Config = {
  embedder: { provider: "ollama", model: "qwen3-embedding:0.6b", baseUrl: "http://127.0.0.1:11434", dimensions: 1024 },
  vectorStore: { provider: "memory", collectionName: "lucky_memories" },
  llm: { provider: "ollama", model: "qwen3.5:4b", baseUrl: "http://127.0.0.1:11434" },
};

const mem0ConfigPath = () => join(getLuckyDir(), "mem0.json");
let cfgCache: { mtime: number; data: Mem0Config } | null = null;

function mergeDefaults(loaded: Partial<Mem0Config> | null): Mem0Config {
  if (!loaded) return structuredClone(DEFAULTS);
  return {
    embedder: { ...DEFAULTS.embedder, ...(loaded.embedder ?? {}) },
    vectorStore: { ...DEFAULTS.vectorStore, ...(loaded.vectorStore ?? {}) },
    llm: { ...DEFAULTS.llm, ...(loaded.llm ?? {}) },
    customInstructions: loaded.customInstructions,
  };
}

function loadMem0Config(): Mem0Config {
  const p = mem0ConfigPath();
  let mtime = 0;
  try { mtime = statSync(p).mtimeMs; } catch { /* missing → defaults (in-memory) */ }
  if (cfgCache && cfgCache.mtime === mtime && mtime > 0) return cfgCache.data;
  let raw: Partial<Mem0Config> | null = null;
  if (existsSync(p)) {
    try { raw = JSON.parse(readFileSync(p, "utf-8")); } catch { raw = null; }
  }
  cfgCache = { mtime, data: mergeDefaults(raw) };
  return cfgCache.data;
}

/** Materialise defaults to disk when no config file exists yet.
 *  Idempotent — safe to call from startup hooks. Existing files are
 *  left untouched so a user's edits never get clobbered. */
function ensureMem0ConfigOnDisk(): void {
  const p = mem0ConfigPath();
  if (existsSync(p)) return;
  mkdirSync(getLuckyDir(), { recursive: true });
  writeFileSync(p, JSON.stringify(DEFAULTS, null, 2));
  cfgCache = null;
}

async function saveMem0Config(updates: Partial<Mem0Config>): Promise<Mem0Config> {
  const merged = { ...loadMem0Config(), ...updates };
  const p = mem0ConfigPath();
  mkdirSync(getLuckyDir(), { recursive: true });
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(merged, null, 2));
  renameSync(tmp, p);
  cfgCache = null;
  return merged;
}

// ── Error / retry ──────────────────────────────────────────────────

export class MemoryError extends Error {
  constructor(
    public readonly code: "extraction_failed" | "network" | "rate_limit" | "timeout" | "storage_failed" | "unknown",
    message: string,
    public readonly attempts: number = 1,
  ) {
    super(message);
    this.name = "MemoryError";
  }
}

function classifyError(e: any): MemoryError["code"] {
  const msg = String(e?.message ?? e);
  if (/abort|timeout|UND_ERR_HEADERS/i.test(msg)) return "timeout";
  if (/rate.?limit|429/i.test(msg)) return "rate_limit";
  if (/fetch failed|network|ECONN|ENOTFOUND|ECONNREFUSED/i.test(msg)) return "network";
  if (/MemoryError|extraction_failed/i.test(msg)) return "extraction_failed";
  return "unknown";
}

function formatError(e: unknown): string {
  const err = e instanceof MemoryError ? e : new MemoryError("unknown", String((e as Error)?.message ?? e));
  return JSON.stringify({
    ok: false,
    error: err.code,
    message: err.message,
    attempts: err.attempts,
    hint: err.code === "extraction_failed"
      ? "no facts extracted — try shorter, more declarative phrasing"
      : err.code === "timeout" || err.code === "network"
        ? "transient — retry after a moment"
        : "see logs",
  });
}

async function withRetry<T>(
  fn: () => Promise<T>,
  opts: { attempts?: number; baseDelayMs?: number; retryOn?: (e: unknown) => boolean } = {},
): Promise<T> {
  const { attempts = 3, baseDelayMs = 200, retryOn } = opts;
  const isRetryable = retryOn ?? ((e) => {
    if (e instanceof MemoryError) return e.code === "network" || e.code === "timeout" || e.code === "rate_limit";
    return true;
  });
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); }
    catch (e) {
      lastErr = e;
      if (i === attempts - 1 || !isRetryable(e)) throw e;
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, i)));
    }
  }
  throw lastErr;
}

// ── mem0 client (lazy) ─────────────────────────────────────────────

let mem: Memory | null = null;

function buildConfig(m: Mem0Config, dataDir: string): Partial<MemoryConfig> {
  return {
    embedder: { provider: m.embedder.provider, config: {
      model: m.embedder.model, baseURL: m.embedder.baseUrl, apiKey: m.embedder.apiKey, embeddingDims: m.embedder.dimensions,
    } },
    vectorStore: { provider: m.vectorStore.provider, config: {
      dbPath: join(dataDir, "mem0-vectors.db"), collectionName: m.vectorStore.collectionName, dimension: m.embedder.dimensions,
    } },
    llm: { provider: m.llm.provider, config: {
      model: m.llm.model, baseURL: m.llm.baseUrl, apiKey: m.llm.apiKey,
    } },
    historyDbPath: join(dataDir, "mem0-history.db"),
  };
}

async function client(): Promise<Memory> {
  if (mem) return mem;
  loadConfig();
  const cfg = loadMem0Config();
  const dataDir = loadConfig().memory.dataDir;
  mem = new Memory(buildConfig(cfg, dataDir));
  const llmAny = (mem as any).llm;
  // Disable qwen3.5's thinking pass — on by default, makes the JSON
  // extraction call take ~90s and trip undici's header timeout.
  if (llmAny?.ollama?.chat) {
    const rawChat = llmAny.ollama.chat.bind(llmAny.ollama);
    llmAny.ollama.chat = (params: any) => rawChat({ think: false, ...params });
  }
  // Append (don't replace) user customInstructions to mem0's own
  // extraction system prompt — mem0 ships a tested prompt, we only
  // add the user's overrides on top.
  const rawGenerate = llmAny.generateResponse.bind(llmAny);
  llmAny.generateResponse = async function (messages: any[], format?: any) {
    const ci = loadMem0Config().customInstructions;
    const result = await rawGenerate(
      ci && messages[0]?.role === "system"
        ? [{ role: "system", content: messages[0].content + `\n\n## Custom Instructions\n${ci}` }, ...messages.slice(1)]
        : messages,
      format,
    );
    if (typeof result !== "string" || !result.trim()) return JSON.stringify({ memory: [] });
    try {
      const parsed = JSON.parse(result);
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.memory)) return JSON.stringify({ memory: [] });
      return result;
    } catch { return JSON.stringify({ memory: [] }); }
  };
  return mem;
}

// ── Ollama auto-pull (background) ──────────────────────────────────

async function ensureOllamaModel(baseUrl: string, model: string, reporter?: PhaseReporter, subId?: number): Promise<void> {
  const tagsResp = await fetch(`${baseUrl}/api/tags`);
  if (!tagsResp.ok) throw new Error(`Cannot reach Ollama at ${baseUrl}`);
  const tags: { models?: Array<{ name: string }> } = await tagsResp.json() as any;
  const names = new Set((tags.models ?? []).map((m) => m.name));
  if (names.has(model) || names.has(model + ":latest") || [...names].some((n) => n.startsWith(model + ":"))) {
    reporter?.progress(subId!, 1, "ready");
    return;
  }
  log.info("Pulling Ollama model %s — this may take a while...", model);
  // stream:true so we get NDJSON progress chunks and can update the
  // reporter's progress bar in place. A non-streaming pull would
  // block silently for minutes.
  const pullResp = await fetch(`${baseUrl}/api/pull`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, stream: true }),
  });
  if (!pullResp.ok || !pullResp.body) {
    const err = await pullResp.text().catch(() => "");
    throw new Error(`Failed to pull ${model}: ${pullResp.status} ${err}`);
  }
  const reader = pullResp.body.getReader();
  const dec = new TextDecoder();
  let buf = ""; let lastPct = -1;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    for (;;) {
      const nl = buf.indexOf("\n");
      if (nl < 0) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const evt = JSON.parse(line) as { total?: number; completed?: number; status?: string };
        if (evt.total && evt.completed && reporter && subId !== undefined) {
          const pct = Math.floor((evt.completed / evt.total) * 100);
          if (pct !== lastPct) { lastPct = pct; reporter.progress(subId, pct / 100, evt.status); }
        }
      } catch { /* malformed line — skip */ }
    }
  }
  log.info("Model %s pulled successfully", model);
  reporter?.progress(subId!, 1, "ready");
}

function ensureOllamaSetup(reporter?: PhaseReporter): void {
  const m = loadMem0Config();
  const ids: number[] = [];
  if (reporter) {
    if (m.embedder.provider === "ollama") ids.push(reporter(`${m.embedder.model}`, "embedder"));
    if (m.llm.provider === "ollama")       ids.push(reporter(`${m.llm.model}`, "llm"));
  }
  const tasks: Promise<void>[] = [];
  let i = 0;
  if (m.embedder.provider === "ollama") tasks.push(ensureOllamaModel(m.embedder.baseUrl, m.embedder.model, reporter, ids[i++]));
  if (m.llm.provider === "ollama" && m.llm.baseUrl) tasks.push(ensureOllamaModel(m.llm.baseUrl, m.llm.model, reporter, ids[i++]));
  if (tasks.length > 0) {
    Promise.allSettled(tasks).then((results) => {
      results.forEach((r, idx) => {
        if (r.status === "rejected" && reporter) reporter.fail(ids[idx], String((r.reason as Error)?.message ?? r.reason));
        else if (r.status === "fulfilled" && reporter) reporter.ok(ids[idx]);
      });
    });
  }
}

// ── CRUD (module-level — callers reach them directly or via tools) ─

/** Persist one or more facts in a single mem0 round-trip. N inputs →
 *  one LLM extraction pass (one Ollama call) instead of N. Throws
 *  `MemoryError` on persistent failure so the caller decides how to
 *  surface it (silent `{ results: [] }` masks real problems). */
export async function addMemory(sessionId: string, content: string | string[], metadata?: Record<string, any>): Promise<SearchResult> {
  const contents = Array.isArray(content) ? content.filter(Boolean) : [content];
  if (!contents.length) return { results: [] };
  const messages = contents.map((c) => ({ role: "user", content: c }));
  // retryOn: only retry network/timeout/rate_limit — extraction_failed
  // and unknown errors won't change on retry. Raw mem0 throws classify
  // as "unknown" by default → retried once, then wrapped at the outer
  // catch below.
  const retryOn = (e: unknown) => {
    const code = e instanceof MemoryError ? e.code : classifyError(e);
    return code === "network" || code === "timeout" || code === "rate_limit";
  };
  const op = async () => {
    const r = await (await client()).add(messages, { agentId: sessionId, metadata });
    if (!r.results?.length) {
      throw new MemoryError("extraction_failed", `LLM extracted no facts from ${contents.length} input(s)`);
    }
    return r;
  };
  try {
    return await withRetry(op, { attempts: 3, baseDelayMs: 500, retryOn });
  } catch (e: any) {
    if (e instanceof MemoryError) throw e;
    throw new MemoryError(classifyError(e), e?.message ?? String(e));
  }
}

export async function searchMemory(sessionId: string, query: string, limit?: number): Promise<SearchResult> {
  try { return await (await client()).search(query, { topK: limit ?? 5, filters: { agent_id: sessionId } }); }
  catch (e: any) { log.error("searchMemory failed: %s", e.message); return { results: [] }; }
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
  try { return await (await client()).getAll({ topK: limit ?? 100, filters: { agent_id: sessionId } }); }
  catch (e: any) { log.error("listMemory failed: %s", e.message); return { results: [] }; }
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

// ── Tools — thin wrappers calling module-level CRUD with sidOf. ───

const searchTool = tool(
  async ({ query, limit = 5 }: { query: string; limit?: number }, config?: any) => {
    try {
      const { results } = await searchMemory(sidOf(config), query, limit);
      return results.length ? results.map((r) => `[${r.id}] ${r.memory}`).join("\n") : "No memories";
    } catch (e) { return formatError(e); }
  },
  {
    name: "memory_search",
    description:
      "Search the agent's long-term memory for entries relevant to the given query. " +
      "Returns semantically relevant results, each prefixed with a truncated ID. " +
      "Memory is scoped to the current session. " +
      "Use this tool to recall past user preferences, decisions, task context, or any information " +
      "previously stored via memory_add. " +
      "The IDs returned here are the entry point for memory_update (edit) and " +
      "memory_delete (remove) — call this first when you need a specific entry's id.",
    schema: z.object({
      query: z.string().describe("Natural language query to search memory with."),
      limit: z.number().optional().describe("Maximum number of results to return. Defaults to 5."),
    }),
  },
);

const addTool = tool(
  async ({ content, contents }: { content?: string; contents?: string[] }, config?: any) => {
    const batch = Array.isArray(contents) ? contents.map(String).filter(Boolean) : null;
    const single = typeof content === "string" && content.trim() ? content : null;
    if (!batch && !single) {
      return JSON.stringify({ ok: false, error: "missing_input", hint: "provide `content` (string) or `contents` (string[])" });
    }
    try {
      const result = await addMemory(sidOf(config), batch ?? single!);
      const ids = result.results.map((r: any) => r.id);
      return JSON.stringify({ ok: true, count: ids.length, ids, idsCsv: ids.join(", ") });
    } catch (e) { return formatError(e); }
  },
  {
    name: "memory_add",
    description:
      "Persist information to the agent's long-term memory for later recall. " +
      "Stored entries are scoped to the current session and can be retrieved via memory_search. " +
      "Pass either `content` (single fact) or `contents` (array of facts — batched into one extraction pass). " +
      "Avoid storing transient information or large data blobs — keep entries concise and fact-oriented.",
    schema: z.object({
      content: z.string().optional().describe("A single fact to store. Mutually exclusive with `contents`."),
      contents: z.array(z.string()).optional().describe("Multiple facts to store in one batched call (one LLM extraction pass). Mutually exclusive with `content`."),
    }),
  },
);

const updateTool = tool(
  async ({ id, content }: { id: string; content: string }, config?: any) => {
    try {
      const newId = await updateMemory(sidOf(config), id, content);
      return newId ? `Memory updated. New ID: ${newId}` : JSON.stringify({ ok: false, error: "update_failed", hint: "id not found or storage error" });
    } catch (e) { return formatError(e); }
  },
  {
    name: "memory_update",
    description:
      "Update an existing memory entry. Since memories are immutable, this creates a new entry " +
      "with the updated content while soft-deleting the old one. " +
      "Returns the new memory ID on success.",
    schema: z.object({
      id: z.string().describe("The ID of the existing memory entry to update."),
      content: z.string().describe("The new, updated content."),
    }),
  },
);

const deleteTool = tool(
  async (args: { ids?: string[]; all?: boolean }, config?: any) => {
    const sid = sidOf(config);
    if (!args.all && (!args.ids || args.ids.length === 0)) {
      return JSON.stringify({ ok: false, error: "missing_input", hint: "provide `ids: string[]` to delete specific entries, or `all: true` to wipe the session" });
    }
    if (args.all && args.ids?.length) {
      return JSON.stringify({ ok: false, error: "conflicting_input", hint: "`all` and `ids` are mutually exclusive" });
    }
    try {
      if (args.all) {
        const ok = await deleteAllMemories(sid);
        return ok ? "All memories for this session deleted" : JSON.stringify({ ok: false, error: "delete_all_failed" });
      }
      const results = await Promise.allSettled((args.ids!).map((id) => deleteMemory(sid, id)));
      const succeeded = results.filter((r) => r.status === "fulfilled" && r.value).length;
      const failed = results.length - succeeded;
      return failed === 0
        ? `Deleted ${succeeded} memor${succeeded === 1 ? "y" : "ies"}: ${args.ids!.join(", ")}`
        : `Deleted ${succeeded}/${results.length}; ${failed} failed (likely already gone): ${args.ids!.join(", ")}`;
    } catch (e) { return formatError(e); }
  },
  {
    name: "memory_delete",
    description:
      "Delete memory entries. Pass `ids` (array) to remove specific entries, or `all: true` to wipe the session. " +
      "`ids` and `all` are mutually exclusive. Single delete is soft (entry stays in storage but disappears from search).",
    schema: z.object({
      ids: z.array(z.string()).optional().describe("IDs of memory entries to delete."),
      all: z.boolean().optional().describe("Set to true to delete every memory for the current session. Cannot be undone."),
    }),
  },
);

// ── ABC impl ────────────────────────────────────────────────────────

function toShape(r: Partial<MemoryItem>): MemoryItemShape {
  return {
    id: r.id ?? "", memory: r.memory ?? "",
    ...(r.metadata ? { metadata: r.metadata as Record<string, unknown> } : {}),
    ...(r.createdAt ? { createdAt: r.createdAt } : {}),
    ...(r.score != null ? { score: r.score } : {}),
  };
}

export class Mem0Provider extends MemoryProvider {
  name() { return "mem0"; }
  async is_available(): Promise<boolean> { return true; }

  async initialize(reporter?: PhaseReporter): Promise<void> {
    // Mem0-specific bootstrap: write defaults to ~/.lucky/mem0.json on
    // first boot, then leave existing files alone; data dir + L1
    // MD-notes dir + ollama model pulls. `reporter` (when supplied)
    // drives the spinner sub-rows for the pull progress. Failures
    // degrade — provider is best-effort amplification, never
    // load-bearing.
    loadConfig();
    ensureMem0ConfigOnDisk();
    const dataDir = loadConfig().memory.dataDir;
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    try { ensureNotesDir(); } catch { /* older build w/o memory-notes — non-fatal */ }
    ensureOllamaSetup(reporter);
    log.info("Mem0Provider initialised");
  }

  getTools(): StructuredTool[] { return [searchTool, addTool, updateTool, deleteTool]; }

  get_config_schema(): ProviderConfigField[] {
    const m = loadMem0Config();
    return [
      { key: "dataDir", type: "string", label: "Data dir", default: loadConfig().memory.dataDir, hint: "Where mem0 stores its vector DB + history" },
      { key: "embedder.provider", type: "select", label: "Embedder provider", options: [
        { value: "ollama", label: "Ollama (local)" }, { value: "openai", label: "OpenAI" },
      ], default: m.embedder.provider },
      { key: "embedder.model", type: "string", label: "Embedder model", default: m.embedder.model },
      { key: "embedder.baseUrl", type: "string", label: "Embedder base URL", default: m.embedder.baseUrl },
      { key: "vectorStore.provider", type: "select", label: "Vector store", options: [
        { value: "memory", label: "In-memory (volatile)" }, { value: "qdrant", label: "Qdrant" },
      ], default: m.vectorStore.provider },
      { key: "customInstructions", type: "string", label: "Custom fact-extraction instructions", hint: "Appended to the LLM that pulls facts out of turns" },
    ];
  }

  async save_config(config: Record<string, unknown>): Promise<void> {
    // Dotted keys (`embedder.model`, `llm.baseUrl`, ...) → ~/.lucky/mem0.json
    const updates: Record<string, any> = {};
    for (const [k, v] of Object.entries(config)) {
      const path = k.split(".");
      let cursor: any = updates;
      for (let i = 0; i < path.length - 1; i++) {
        cursor[path[i]] ??= {};
        cursor = cursor[path[i]];
      }
      cursor[path[path.length - 1]] = v;
    }
    await saveMem0Config(updates);
    // Rebuild the mem0 client so a provider/embedder swap takes effect
    // on the next request without a restart.
    mem = null;
    log.info("Mem0Provider config saved");
  }

  async system_prompt_block(_ctx: ProviderContext): Promise<string> { return ""; }

  async prefetch(ctx: ProviderContext, query: string): Promise<ProviderPrefetch> {
    if (!query) return {};
    try {
      const block = await buildMemoryContext(ctx.sessionId, query, 3);
      return block ? { block } : {};
    } catch (e) { log.warn({ err: (e as Error).message }, "mem0 prefetch failed"); return {}; }
  }

  async sync_turn(ctx: ProviderContext, user: string, assistant: string): Promise<void> {
    try { await addMemory(ctx.sessionId, `User: ${user}\nAssistant: ${assistant}`.slice(0, 4000)); }
    catch (e) { log.warn({ err: (e as Error).message }, "mem0 sync_turn failed"); }
  }

  async on_memory_write(ctx: ProviderContext, target: "memory" | "user", content: string): Promise<void> {
    try { await addMemory(ctx.sessionId, `${target}: ${content}`.slice(0, 4000)); }
    catch (e) { log.warn({ err: (e as Error).message }, "mem0 on_memory_write failed"); }
  }

  async on_pre_compress(ctx: ProviderContext, _tokens: number, _window: number, older?: any[]): Promise<void> {
    if (!older || older.length < 2) return;
    const blob = older.map((m: any) => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n---\n").slice(0, 4000);
    try { await addMemory(ctx.sessionId, `[compressed ${older.length} older messages] ${blob}`); }
    catch (e) { log.warn({ err: (e as Error).message }, "mem0 on_pre_compress failed"); }
  }

  async on_session_end(_ctx: ProviderContext): Promise<void> {
    // mem0 keeps its store on disk; nothing to flush.
  }

  // ── ABC CRUD (called by `lucky memory *` CLI / TUI `/memory` slash
  //    commands via `getActiveProvider()?.method(ctx, ...)`). Translate
  //    ctx → sessionId and delegate to the module-level CRUD; no
  //    duplicated logic, no `toShape`/filtering differences from the
  //    raw mem0 responses.

  async addMemory(ctx: ProviderContext, content: string | string[], metadata?: Record<string, unknown>): Promise<MemorySearchResult> {
    const inputs = Array.isArray(content) ? content : [content];
    const out: MemoryItemShape[] = [];
    for (const c of inputs) {
      const r = await addMemory(ctx.sessionId, c, metadata as Record<string, any> | undefined);
      for (const m of r.results) out.push(toShape(m));
    }
    return { results: out };
  }

  async searchMemory(ctx: ProviderContext, query: string, limit?: number): Promise<MemorySearchResult> {
    if (!query) return { results: [] };
    const r = await searchMemory(ctx.sessionId, query, limit);
    return { results: r.results.map(toShape) };
  }

  async getMemory(_ctx: ProviderContext, id: string): Promise<MemoryItemShape | null> {
    const m = await getMemory(id);
    return m ? toShape(m) : null;
  }

  async getMemoryHistory(_ctx: ProviderContext, id: string): Promise<unknown[]> {
    return await getMemoryHistory(id);
  }

  async listMemory(ctx: ProviderContext, limit?: number): Promise<MemorySearchResult> {
    const r = await listMemory(ctx.sessionId, limit);
    return { results: r.results.map(toShape) };
  }

  async updateMemory(ctx: ProviderContext, id: string, content: string, metadata?: Record<string, unknown>): Promise<string> {
    return await updateMemory(ctx.sessionId, id, content, metadata as Record<string, any> | undefined);
  }

  async deleteMemory(ctx: ProviderContext, id: string): Promise<boolean> {
    return await deleteMemory(ctx.sessionId, id);
  }

  async deleteAllMemories(ctx: ProviderContext): Promise<boolean> {
    return await deleteAllMemories(ctx.sessionId);
  }
}

// ── Registry ──────────────────────────────────────────────────────
// The Provider registry is a flat Map keyed by `provider.name()` —
// built-ins and external plugins all live in the same namespace and
// register via the SAME `registerProvider` call. Activation reads
// `config.memory.provider` and picks the matching entry via
// `activateProvider(name)` (in memory-provider.ts); if multiple
// providers register under the same name, the last writer wins, so
// a plugin can override the built-in mem0 without forking.
//
//   Built-in (this file, imported by plugin-loader.ts at startup):
//     registerProvider(new Mem0Provider());
//
//   External plugin (any package, Hermes / Honcho / Hindsight / etc):
//     import { registerProvider } from "lucky/services/providers/memory-provider";
//     registerProvider(new HermesProvider());
//
// `plugin-loader.ts` imports this module so the built-in is in the
// registry on every process start; external plugins are loaded via
// `lucky plugin install <name>` and register themselves the same way.
registerProvider(new Mem0Provider());