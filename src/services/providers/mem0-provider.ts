/** Mem0Provider — the default `MemoryProvider` impl, plus the mem0
 *  CRUD / ollama-setup helpers the rest of the codebase already calls.
 *  Class methods on `Mem0Provider` reuse the same module-level functions
 *  directly — no dynamic-import dance through `../memory.js`. */

import { Memory } from "mem0ai/oss";
import type { MemoryConfig, SearchResult, MemoryItem } from "mem0ai/oss";
import { tool } from "langchain";
import type { StructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";
import { config, loadConfig, writeConfig } from "@/config/index.js";
import logger, { type PhaseReporter } from "@/utils/logger.js";
import {
  MemoryProvider,
  type ProviderContext,
  type ProviderPrefetch,
  type ProviderConfigField,
} from "./memory-provider.js";
import { registerProvider, activateProvider, getActiveProvider, deactivateProvider } from "./memory-provider.js";
import { DEFAULT_SESSION } from "@/agents/state.js";

const log = logger("mem0-provider");

/** Pull the sessionId from a LangChain RunnableConfig. Provider tool
 *  calls receive the full config; we only need the sessionId. */
const sidOf = (config?: any) => config?.configurable?.sessionId || DEFAULT_SESSION;

/** Render a thrown error as a structured JSON envelope for the LLM.
 *  Always include `error` + `message` so the agent can self-correct;
 *  add `hint` only for the common failure modes. */
function formatError(e: unknown): string {
  const err = e instanceof MemoryError ? e : new MemoryError("unknown", String((e as Error)?.message ?? e), e);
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

// ── mem0 client wiring (lazy) ──────────────────────────────────────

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
  // CLI subcommands reach memory directly (e.g. `lucky memory list`)
  // without initCoreServices(); mirror the guard so every entry point
  // is self-sufficient.
  if (!config) loadConfig();
  if (!ready) {
    mem = new Memory(buildConfig());
    const llmAny = (mem as any).llm;
    if (llmAny?.ollama?.chat) {
      // Disable the model's "thinking" pass — qwen3.5 ships thinking on
      // by default, which makes the JSON extraction call take ~90s and
      // trip undici's header timeout. `think: false` keeps the same
      // JSON enforcement via `format: "json"` while staying under a
      // second per call.
      const rawChat = llmAny.ollama.chat.bind(llmAny.ollama);
      llmAny.ollama.chat = (params: any) => rawChat({ think: false, ...params });
    }
    const rawGenerate = llmAny.generateResponse.bind(llmAny);
    llmAny.generateResponse = async function (messages: any[], format?: any) {
      const ci = config.memory.customInstructions;
      // qwen3.5 with think:false invents its own JSON shape ("new_memories")
      // unless we spell out the schema. Mirror mem0's AdditiveExtractionSchema:
      // {"memory": [{"id": "...", "text": "...", "attributed_to"?: "user"|"assistant"}]}.
      const jsonDirective = '\n\n## Output format\nRespond with ONLY this JSON shape and nothing else — no prose, no markdown fences:\n{"memory": [{"id": "0", "text": "<fact>", "attributed_to": "user"}]}\nIf no facts to extract, return {"memory": []}.';
      const result = await rawGenerate(
        ci && messages[0]?.role === "system"
          ? [{ role: "system", content: messages[0].content + jsonDirective + `\n\n## Custom Instructions\n${ci}` }, ...messages.slice(1)]
          : messages[0]?.role === "system"
            ? [{ role: "system", content: messages[0].content + jsonDirective }, ...messages.slice(1)]
            : messages,
        format,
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
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: true }),
  });
  if (!pullResp.ok || !pullResp.body) {
    const err = await pullResp.text().catch(() => "");
    throw new Error(`Failed to pull ${model}: ${pullResp.status} ${err}`);
  }
  const reader = pullResp.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let lastPct = -1;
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

async function ensureOllamaSetup(reporter?: PhaseReporter): Promise<void> {
  const m = config.memory;
  const ids: number[] = [];
  if (reporter) {
    if (m.embedder.provider === "ollama") ids.push(reporter(`${m.embedder.model}`, "embedder"));
    if (m.llm.provider === "ollama")       ids.push(reporter(`${m.llm.model}`, "llm"));
  }
  const tasks: Promise<void>[] = [];
  let i = 0;
  if (m.embedder.provider === "ollama") tasks.push(ensureOllamaModel(m.embedder.baseUrl, m.embedder.model, reporter, ids[i++]));
  if (m.llm.provider === "ollama")       tasks.push(ensureOllamaModel(m.llm.baseUrl, m.llm.model, reporter, ids[i++]));
  if (tasks.length > 0) {
    const results = await Promise.allSettled(tasks);
    results.forEach((r, idx) => {
      if (r.status === "rejected" && reporter) reporter.fail(ids[idx], String((r.reason as Error)?.message ?? r.reason));
      else if (r.status === "fulfilled" && reporter) reporter.ok(ids[idx]);
    });
  }
}

// ── Public module-level helpers (callable directly by agent/CLI/TUI) ─

/** Structured error from the memory subsystem. Callers can `instanceof`-check
 *  and surface a real cause to the LLM instead of "Memory save failed".
 *  `attempts` > 1 means the call was retried before failing. */
export class MemoryError extends Error {
  constructor(
    public readonly code: "extraction_failed" | "network" | "rate_limit" | "timeout" | "storage_failed" | "unknown",
    message: string,
    public readonly cause?: unknown,
    public readonly attempts: number = 1,
  ) {
    super(message);
    this.name = "MemoryError";
  }
}

/** Retry a memory op with exponential backoff. Network / timeout / rate-limit
 *  errors get retried; extraction_failed (LLM returned 0 facts) and structural
 *  errors do NOT — retrying won't change the LLM's mind on the same input. */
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
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (i === attempts - 1 || !isRetryable(e)) throw e;
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, i)));
    }
  }
  throw lastErr;
}

function classifyError(e: any): MemoryError["code"] {
  const msg = String(e?.message ?? e);
  if (/abort|timeout|UND_ERR_HEADERS/i.test(msg)) return "timeout";
  if (/rate.?limit|429/i.test(msg)) return "rate_limit";
  if (/fetch failed|network|ECONN|ENOTFOUND|ECONNREFUSED/i.test(msg)) return "network";
  if (/MemoryError|extraction_failed/i.test(msg)) return "extraction_failed";
  return "unknown";
}

/** Persist one or more facts in a single mem0 round-trip. Accepts either
 *  a single string or an array — the LLM extraction pass sees all entries
 *  at once and returns a combined fact list, so N inputs cost 1 Ollama
 *  call instead of N. Retries on transient failures (3× exp backoff);
 *  throws `MemoryError` on persistent failure so the caller decides how
 *  to surface it (silent `{ results: [] }` masks real problems). */
export async function addMemory(sessionId: string, content: string | string[], metadata?: Record<string, any>): Promise<SearchResult> {
  const contents = Array.isArray(content) ? content.filter(Boolean) : [content];
  if (!contents.length) return { results: [] };
  const messages = contents.map((c) => ({ role: "user", content: c }));
  try {
    return await withRetry(async () => {
      try {
        // infer:false skips mem0's LLM extraction pass — the agent has
        // already curated what to save, and qwen3.5:4b with think:false
        // is unreliable at the extraction schema. Raw storage is
        // faster and 100% reliable.
        const r = await (await client()).add(messages, { agentId: sessionId, metadata, infer: false });
        if (!r.results?.length) {
          throw new MemoryError("storage_failed", `mem0 returned 0 results for ${contents.length} input(s)`, undefined, 1);
        }
        return r;
      } catch (e: any) {
        if (e instanceof MemoryError) throw e;
        throw new MemoryError(classifyError(e), e?.message ?? String(e), e);
      }
    }, { attempts: 3, baseDelayMs: 500 });
  } catch (e) {
    if (e instanceof MemoryError) {
      log.error("addMemory(%d) failed after %d attempts: [%s] %s", contents.length, e.attempts, e.code, e.message);
      throw e;
    }
    throw new MemoryError("unknown", String((e as Error)?.message ?? e), e);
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

// ── ABC impl ────────────────────────────────────────────────────────

const searchTool = tool(
  async ({ query, limit = 5 }: { query: string; limit?: number }, config?: any) => {
    try {
      const { results } = await searchMemory(sidOf(config), query, limit);
      return results.length ? results.map((r) => `[${r.id}] ${r.memory}`).join("\n") : "No memories";
    } catch (e) { return `memory_search error: ${(e as Error).message}`; }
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

export class Mem0Provider extends MemoryProvider {
  name_ = "mem0";

  name(): string {
    return this.name_;
  }

  async is_available(): Promise<boolean> {
    // mem0 ships with the project; always available.
    return true;
  }

  async initialize(reporter?: PhaseReporter): Promise<void> {
    // Mem0-specific bootstrap: data dir + L1 MD-notes dir + ollama
    // model pulls. `reporter` (when supplied) drives the spinner
    // sub-rows for the pull progress. Failures degrade — provider
    // is best-effort amplification, never load-bearing.
    if (!config) loadConfig();
    const dataDir = config.memory.dataDir;
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
    try {
      const { ensureNotesDir } = await import("../memory-notes.js");
      ensureNotesDir();
    } catch { /* memory-notes not present (older build) — non-fatal */ }
    ensureOllamaSetup(reporter).catch((e: any) => log.error("Ollama setup failed: %s", e.message));
    log.info("Mem0Provider initialised");
  }

  getTools(): StructuredTool[] {
    return [searchTool, addTool, updateTool, deleteTool];
  }

  get_config_schema(): ProviderConfigField[] {
    const cfg = loadConfig().memory;
    return [
      { key: "dataDir", type: "string", label: "Data dir", default: cfg.dataDir, hint: "Where mem0 stores its vector DB + history" },
      { key: "embedder.provider", type: "select", label: "Embedder provider", options: [
        { value: "ollama", label: "Ollama (local)" },
        { value: "openai", label: "OpenAI" },
      ], default: cfg.embedder.provider },
      { key: "embedder.model", type: "string", label: "Embedder model", default: cfg.embedder.model },
      { key: "embedder.baseUrl", type: "string", label: "Embedder base URL", default: cfg.embedder.baseUrl },
      { key: "vectorStore.provider", type: "select", label: "Vector store", options: [
        { value: "memory", label: "In-memory (volatile)" },
        { value: "qdrant", label: "Qdrant" },
      ], default: cfg.vectorStore.provider },
      { key: "customInstructions", type: "string", label: "Custom fact-extraction instructions", hint: "Appended to the LLM that pulls facts out of turns" },
    ];
  }

  async save_config(config: Record<string, unknown>): Promise<void> {
    const cfg = loadConfig();
    const merged = { ...cfg.memory } as any;
    for (const [k, v] of Object.entries(config)) {
      const path = k.split(".");
      let cursor = merged;
      for (let i = 0; i < path.length - 1; i++) {
        cursor[path[i]] ??= {};
        cursor = cursor[path[i]];
      }
      cursor[path[path.length - 1]] = v;
    }
    writeConfig({ ...cfg, memory: merged });
    log.info("Mem0Provider config saved");
  }

  async system_prompt_block(_ctx: ProviderContext): Promise<string> {
    // mem0 doesn't carry a separate user profile — the MD USER.md
    // layer owns that. Return "" so the system prompt stays clean.
    return "";
  }

  async prefetch(ctx: ProviderContext, query: string): Promise<ProviderPrefetch> {
    if (!query) return {};
    try {
      const block = await buildMemoryContext(ctx.sessionId, query, 3);
      return block ? { block } : {};
    } catch (e) {
      log.warn({ err: (e as Error).message }, "mem0 prefetch failed");
      return {};
    }
  }

  async sync_turn(ctx: ProviderContext, user: string, assistant: string): Promise<void> {
    try {
      await addMemory(ctx.sessionId, `User: ${user}\nAssistant: ${assistant}`.slice(0, 4000));
    } catch (e) {
      log.warn({ err: (e as Error).message }, "mem0 sync_turn failed");
    }
  }

  async on_memory_write(ctx: ProviderContext, target: "memory" | "user", content: string): Promise<void> {
    try {
      await addMemory(ctx.sessionId, `${target}: ${content}`.slice(0, 4000));
    } catch (e) {
      log.warn({ err: (e as Error).message }, "mem0 on_memory_write failed");
    }
  }

  async on_turn_start(_ctx: ProviderContext): Promise<void> {
    // mem0 is stateless w.r.t. turns — there's no per-session cache to
    // refresh and the per-turn work (prefetch) runs synchronously right
    // before the LLM call. Nothing to warm here; log only so debug
    // traces show the cadence.
    log.debug("mem0: on_turn_start");
  }

  async queue_prefetch(ctx: ProviderContext, query: string): Promise<void> {
    // Pre-warm the embedder by running the same search the next turn's
    // prefetch will hit. Conversations tend to stay on-topic across
    // turns, so the embeddings overlap and the next sync prefetch
    // resolves faster (Ollama-side cache hit). No-op when no query.
    if (!query) return;
    try {
      await searchMemory(ctx.sessionId, query, 3);
    } catch (e) {
      log.warn({ err: (e as Error).message }, "mem0 queue_prefetch failed");
    }
  }

  async on_pre_compress(ctx: ProviderContext, currentTokens: number, _window: number): Promise<void> {
    // Defensive flush point. sync_turn mirrors every completed turn
    // into mem0 already, but a transient failure (network blip,
    // provider restart) can leave a gap. Compaction throws the older
    // messages away forever — once they're gone from the checkpoint,
    // the only record of them is whatever the Provider stored. We
    // can't reconstruct the lost turns here (state.messages hasn't
    // been compacted yet, but rebuilding them via the LLM would
    // duplicate work); we just log so post-mortem traces show we
    // hit this path. Best-effort.
    log.debug({ sessionId: ctx.sessionId, currentTokens }, "mem0: on_pre_compress");
  }

  async on_delegation(ctx: ProviderContext, task: { type: string; taskId: string }): Promise<void> {
    // Cron / task scratch sessions get a fresh sessionId each tick and
    // start with a clean checkpoint (cron resets; tasks recover from
    // checkpoint). mem0 has no per-session state to warm, so log only.
    log.debug({ sessionId: ctx.sessionId, task }, "mem0: on_delegation");
  }

  async on_session_end(ctx: ProviderContext): Promise<void> {
    log.info({ sessionId: ctx.sessionId }, "mem0: session ended");
    // mem0 keeps its store on disk; nothing to flush.
  }
}

/** Register + activate the Provider named in `config.memory.provider`.
 *  Built-ins (mem0) self-register on module load so the registry is
 *  populated whenever this file is imported; future Providers must
 *  call `registerProvider()` themselves before this resolves. Empty
 *  config → no-op (built-ins run alone). Called from bootstrap. */
/** Activate the configured Provider (config.memory.provider) and
 *  register its tools into the shared agent tools array. Single entry
 *  point for bootstrap; pairs activation with the tool registration so
 *  callers never see them apart. */
export async function initProvider(): Promise<boolean> {
  const ok = await activateConfiguredProvider();
  if (!ok) return false;
  const { getActiveProvider } = await import("./memory-provider.js");
  const { registerProviderTools } = await import("@/agents/tools.js");
  registerProviderTools(getActiveProvider()!);
  return true;
}

export async function activateConfiguredProvider(): Promise<boolean> {
  const name = loadConfig().memory.provider;
  if (!name) return false;
  if (!activateProvider(name)) {
    log.warn({ name }, "configured provider not in registry");
    return false;
  }
  const p = getActiveProvider()!;
  if (!(await p.is_available())) {
    deactivateProvider();
    return false;
  }
  try {
    await p.initialize();
    return true;
  } catch (e) {
    log.warn({ name, err: (e as Error).message }, "provider failed to activate");
    deactivateProvider();
    return false;
  }
}

// Self-register so config-driven activation works regardless of
// import order. Idempotent — later `registerProvider` calls overwrite.
registerProvider(new Mem0Provider());
