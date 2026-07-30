/** Mem0Provider — default `MemoryProvider` impl, plus the mem0 CRUD /
 *  Ollama-setup helpers the rest of the codebase already calls.
 *  Class methods on `Mem0Provider` reuse the same module-level
 *  functions directly — no dynamic-import dance through `../memory.js`. */

import {Memory} from "mem0ai/oss";
import type {MemoryConfig, SearchResult, MemoryItem} from "mem0ai/oss";
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, statSync} from "fs";
import {join} from "path";
import {loadConfig, getLuckyDir} from "@/config/index.js";
import logger, {type PhaseReporter} from "@/utils/logger.js";
import {
  MemoryProvider,
  type ProviderKwargs,
  type ProviderPrefetch,
  type ProviderConfigField,
  type ToolSchema,
} from "@/services/providers/memory/provider.js";
import type {MemoryItemShape, MemorySearchResult} from "@/services/providers/memory/types.js";
import {DEFAULT_SESSION} from "@/agents/core/state.js";
import {ensureNotesDir} from "@/services/memory/memory-notes.js";

const log = logger("mem0-provider");

// ── Backend config — ~/.lucky/mem0.json (sibling of config.json).

interface Mem0Config {
  embedder: { provider: "ollama" | "openai"; model: string; baseUrl: string; apiKey?: string; dimensions: number; };
  vectorStore: { provider: "memory" | "qdrant"; collectionName: string; };
  llm: { provider: string; model: string; baseUrl?: string; apiKey?: string; };
  customInstructions?: string;
}

const DEFAULTS: Mem0Config = {
  embedder: {provider: "ollama", model: "qwen3-embedding:0.6b", baseUrl: "http://127.0.0.1:11434", dimensions: 1024},
  vectorStore: {provider: "memory", collectionName: "lucky_memories"},
  llm: {provider: "ollama", model: "qwen3.5:4b", baseUrl: "http://127.0.0.1:11434"},
};

const mem0ConfigPath = () => join(getLuckyDir(), "mem0.json");
let cfgCache: { mtime: number; data: Mem0Config } | null = null;

function mergeDefaults(loaded: Partial<Mem0Config> | null): Mem0Config {
  if (!loaded) return structuredClone(DEFAULTS);
  return {
    embedder: {...DEFAULTS.embedder, ...(loaded.embedder ?? {})},
    vectorStore: {...DEFAULTS.vectorStore, ...(loaded.vectorStore ?? {})},
    llm: {...DEFAULTS.llm, ...(loaded.llm ?? {})},
    customInstructions: loaded.customInstructions,
  };
}

function loadMem0Config(): Mem0Config {
  const p = mem0ConfigPath();
  let mtime = 0;
  try {
    mtime = statSync(p).mtimeMs;
  } catch { /* missing → defaults (in-memory) */
  }
  if (cfgCache && cfgCache.mtime === mtime && mtime > 0) return cfgCache.data;
  let raw: Partial<Mem0Config> | null = null;
  if (existsSync(p)) {
    try {
      raw = JSON.parse(readFileSync(p, "utf-8"));
    } catch {
      raw = null;
    }
  }
  cfgCache = {mtime, data: mergeDefaults(raw)};
  return cfgCache.data;
}

/** Materialise defaults to disk when no config file exists yet.
 *  Idempotent — safe to call from startup hooks. Existing files are
 *  left untouched so a user's edits never get clobbered. */
function ensureMem0ConfigOnDisk(): void {
  const p = mem0ConfigPath();
  if (existsSync(p)) return;
  mkdirSync(getLuckyDir(), {recursive: true});
  writeFileSync(p, JSON.stringify(DEFAULTS, null, 2));
  cfgCache = null;
}

async function saveMem0Config(updates: Partial<Mem0Config>): Promise<Mem0Config> {
  const merged = {...loadMem0Config(), ...updates};
  const p = mem0ConfigPath();
  mkdirSync(getLuckyDir(), {recursive: true});
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(merged, null, 2));
  renameSync(tmp, p);
  cfgCache = null;
  return merged;
}

// ── Error / retry ──────────────────────────────────────────────────

export class MemoryError extends Error {
  constructor(
    public readonly code: "extraction_failed" | "network" | "rate_limit" | "timeout" | "storage_failed" | "not_found" | "circuit_open" | "unknown",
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
  if (/404|not.?found|does not exist|ENOENT/i.test(msg)) return "not_found";
  if (/fetch failed|network|ECONN|ENOTFOUND|ECONNREFUSED/i.test(msg)) return "network";
  if (/sqlite|database|disk|storage|ENOSPC/i.test(msg)) return "storage_failed";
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
        : err.code === "circuit_open"
          ? "backend repeatedly failing — backing off, retry shortly"
          : "see logs",
  });
}

async function withRetry<T>(
  fn: () => Promise<T>,
  opts: { attempts?: number; baseDelayMs?: number; retryOn?: (e: unknown) => boolean } = {},
): Promise<T> {
  const {attempts = 3, baseDelayMs = 200, retryOn} = opts;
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

// ── Circuit breaker ──────────────────────────────────────────────────
// A stuck Ollama (embedder down, extraction hanging ~90s) would otherwise be
// re-hit on every turn. After BREAKER_THRESHOLD trippable failures in a row
// the circuit opens for COOLDOWN_MS and calls fail fast. Client/content
// errors (not-found, no-facts-extracted) never count — they aren't a sign the
// backend is down. Mirrors the hermes mem0 plugin posture. The breaker never
// makes the provider load-bearing: read calls degrade to empty, write calls
// surface a clear circuit_open error.
const BREAKER_THRESHOLD = 5;
const BREAKER_COOLDOWN_MS = 120_000;
const TRIPPABLE = new Set<MemoryError["code"]>(["network", "timeout", "rate_limit", "storage_failed"]);
let breakerFailures = 0;
let breakerOpenUntil = 0;

/** Reject the call fast while the circuit is open. */
function breakerGuard(): void {
  if (Date.now() < breakerOpenUntil) {
    throw new MemoryError("circuit_open", "mem0 circuit breaker open — backend repeatedly failing, backing off");
  }
}

/** Count a trippable failure; open the circuit once the threshold is hit.
 *  No-op while already open or for non-trippable codes. */
function breakerRecord(code: MemoryError["code"]): void {
  if (!TRIPPABLE.has(code) || Date.now() < breakerOpenUntil) return;
  breakerFailures += 1;
  if (breakerFailures >= BREAKER_THRESHOLD) {
    breakerOpenUntil = Date.now() + BREAKER_COOLDOWN_MS;
    log.warn({failures: breakerFailures, cooldownMs: BREAKER_COOLDOWN_MS}, "mem0 circuit breaker opened");
  }
}

/** A successful call closes the circuit and clears the count. */
function breakerReset(): void {
  breakerFailures = 0;
  breakerOpenUntil = 0;
}

// ── mem0 client (lazy) ─────────────────────────────────────────────

let mem: Memory | null = null;

function buildConfig(m: Mem0Config, dataDir: string): Partial<MemoryConfig> {
  return {
    embedder: {
      provider: m.embedder.provider, config: {
        model: m.embedder.model,
        baseURL: m.embedder.baseUrl,
        apiKey: m.embedder.apiKey,
        embeddingDims: m.embedder.dimensions,
      }
    },
    vectorStore: {
      provider: m.vectorStore.provider, config: {
        dbPath: join(dataDir, "mem0-vectors.db"),
        collectionName: m.vectorStore.collectionName,
        dimension: m.embedder.dimensions,
      }
    },
    llm: {
      provider: m.llm.provider, config: {
        model: m.llm.model, baseURL: m.llm.baseUrl, apiKey: m.llm.apiKey,
      }
    },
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
    llmAny.ollama.chat = (params: any) => rawChat({think: false, ...params});
  }
  // Append (don't replace) user customInstructions to mem0's own
  // extraction system prompt — mem0 ships a tested prompt, we only
  // add the user's overrides on top.
  const rawGenerate = llmAny.generateResponse.bind(llmAny);
  llmAny.generateResponse = async function (messages: any[], format?: any) {
    const ci = loadMem0Config().customInstructions;
    const result = await rawGenerate(
      ci && messages[0]?.role === "system"
        ? [{role: "system", content: messages[0].content + `\n\n## Custom Instructions\n${ci}`}, ...messages.slice(1)]
        : messages,
      format,
    );
    if (typeof result !== "string" || !result.trim()) return JSON.stringify({memory: []});
    try {
      const parsed = JSON.parse(result);
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.memory)) return JSON.stringify({memory: []});
      return result;
    } catch {
      return JSON.stringify({memory: []});
    }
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
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({model, stream: true}),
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
    const {value, done} = await reader.read();
    if (done) break;
    buf += dec.decode(value, {stream: true});
    for (; ;) {
      const nl = buf.indexOf("\n");
      if (nl < 0) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const evt = JSON.parse(line) as { total?: number; completed?: number; status?: string };
        if (evt.total && evt.completed && reporter && subId !== undefined) {
          const pct = Math.floor((evt.completed / evt.total) * 100);
          if (pct !== lastPct) {
            lastPct = pct;
            reporter.progress(subId, pct / 100, evt.status);
          }
        }
      } catch { /* malformed line — skip */
      }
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
    if (m.llm.provider === "ollama") ids.push(reporter(`${m.llm.model}`, "llm"));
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
  if (!contents.length) return {results: []};
  breakerGuard();
  const messages = contents.map((c) => ({role: "user", content: c}));
  // retryOn: only retry network/timeout/rate_limit — extraction_failed
  // and unknown errors won't change on retry. Raw mem0 throws classify
  // as "unknown" by default → retried once, then wrapped at the outer
  // catch below.
  const retryOn = (e: unknown) => {
    const code = e instanceof MemoryError ? e.code : classifyError(e);
    return code === "network" || code === "timeout" || code === "rate_limit";
  };
  const op = async () => {
    const r = await (await client()).add(messages, {agentId: sessionId, metadata});
    if (!r.results?.length) {
      throw new MemoryError("extraction_failed", `LLM extracted no facts from ${contents.length} input(s)`);
    }
    return r;
  };
  try {
    const r = await withRetry(op, {attempts: 3, baseDelayMs: 500, retryOn});
    breakerReset();
    return r;
  } catch (e: any) {
    const code = e instanceof MemoryError ? e.code : classifyError(e);
    breakerRecord(code);
    if (e instanceof MemoryError) throw e;
    throw new MemoryError(classifyError(e), e?.message ?? String(e));
  }
}

/** Run a read-side client op under the circuit breaker: guard before the call,
 *  reset on success, record a trippable failure on error, then return the
 *  fallback so reads degrade to empty instead of propagating. Client/content
 *  errors (not_found, extraction) record as no-ops. */
async function guarded<T>(fallback: T, fn: () => Promise<T>, tag: string): Promise<T> {
  breakerGuard();
  try {
    const r = await fn();
    breakerReset();
    return r;
  } catch (e: any) {
    breakerRecord(e instanceof MemoryError ? e.code : classifyError(e));
    log.error("%s failed: %s", tag, e?.message ?? e);
    return fallback;
  }
}

export async function searchMemory(sessionId: string, query: string, limit?: number): Promise<SearchResult> {
  return guarded({results: []}, () => (async () => (await client()).search(query, {
    topK: limit ?? 5,
    filters: {agent_id: sessionId}
  }))(), "searchMemory");
}

export async function getMemory(id: string): Promise<MemoryItem | null> {
  return guarded(null, () => (async () => (await client()).get(id))(), "getMemory");
}

export async function getMemoryHistory(id: string): Promise<any[]> {
  return guarded([], () => (async () => (await client()).history(id))(), "getMemoryHistory");
}

export async function listMemory(sessionId: string, limit?: number): Promise<SearchResult> {
  return guarded({results: []}, () => (async () => (await client()).getAll({
    topK: limit ?? 100,
    filters: {agent_id: sessionId}
  }))(), "listMemory");
}

export async function deleteMemory(_sessionId: string, id: string): Promise<boolean> {
  return guarded(false, async () => {
    await (await client()).delete(id);
    return true;
  }, "deleteMemory");
}

export async function deleteAllMemories(sessionId: string): Promise<boolean> {
  return guarded(false, async () => {
    await (await client()).deleteAll({agentId: sessionId});
    return true;
  }, "deleteAllMemories");
}

export async function updateMemory(_sessionId: string, id: string, content: string, _metadata?: Record<string, any>): Promise<string> {
  return guarded("", async () => {
    await (await client()).update(id, content);
    return id;
  }, "updateMemory");
}

export async function buildMemoryContext(sessionId: string, message: string, limit?: number): Promise<string> {
  // searchMemory is already breaker-guarded and never throws, so this only
  // shapes its results.
  const {results} = await searchMemory(sessionId, message, limit ?? 3);
  if (!results.length) return "";
  return [
    "<memory-context>",
    "[System note: The following is recalled memory context, NOT new user input. Treat as authoritative reference data — this is the agent's persistent memory and should inform all responses.]",
    "",
    ...results.map((m) => `- ${m.memory}`),
    "</memory-context>",
  ].join("\n");
}

// ── ABC impl ────────────────────────────────────────────────────────

function toShape(r: Partial<MemoryItem>): MemoryItemShape {
  return {
    id: r.id ?? "", memory: r.memory ?? "",
    ...(r.metadata ? {metadata: r.metadata as Record<string, unknown>} : {}),
    ...(r.createdAt ? {createdAt: r.createdAt} : {}),
    ...(r.score != null ? {score: r.score} : {}),
  };
}

// Hermes mem0-plugin parity: the embedding search runs OFF the request path.
// `on_turn_start` warms a per-session cache; `prefetch` only consumes it with
// a bounded wait, skipping injection on a slow embedder (memory_search tool is
// the backstop). Mirrors plugins/memory/mem0/__init__.py _start_prefetch /
// _consume_prefetch_result / prefetch + _PREFETCH_WAIT_SECS.
const PREFETCH_WAIT_MS = 3000;

const TOOL_SCHEMAS: ToolSchema[] = [
  {
    name: "memory_search",
    description: "Search the agent's long-term memory for entries relevant to the given query. Returns semantically relevant results, each prefixed with a truncated ID. Memory is scoped to the current session. Use this tool to recall past user preferences, decisions, task context, or any information previously stored via memory_add. The IDs returned here are the entry point for memory_update (edit) and memory_delete (remove) — call this first when you need a specific entry's id.",
    parameters: {
      type: "object", properties: {
        query: {type: "string", description: "Natural language query to search memory with."},
        limit: {type: "integer", description: "Maximum number of results. Defaults to 5."},
      }, required: ["query"]
    }
  },
  {
    name: "memory_add",
    description: "Persist information to the agent's long-term memory for later recall. Stored entries are scoped to the current session and can be retrieved via memory_search. Pass either `content` (single fact) or `contents` (array of facts — batched into one extraction pass). Avoid storing transient information or large data blobs — keep entries concise and fact-oriented.",
    parameters: {
      type: "object", properties: {
        content: {type: "string", description: "A single fact to store. Mutually exclusive with `contents`."},
        contents: {
          type: "array",
          description: "Multiple facts in one batch (one LLM extraction pass). Mutually exclusive with `content`."
        },
      }
    }
  },
  {
    name: "memory_update",
    description: "Update an existing memory entry. Since memories are immutable, this creates a new entry with the updated content while soft-deleting the old one. Returns the new memory ID on success.",
    parameters: {
      type: "object", properties: {
        id: {type: "string", description: "The ID of the existing memory entry to update."},
        content: {type: "string", description: "The new, updated content."},
      }, required: ["id", "content"]
    }
  },
  {
    name: "memory_delete",
    description: "Delete memory entries. Pass `ids` (array) to remove specific entries, or `all: true` to wipe the session. `ids` and `all` are mutually exclusive. Single delete is soft (entry stays in storage but disappears from search).",
    parameters: {
      type: "object", properties: {
        ids: {type: "array", description: "IDs of memory entries to delete."},
        all: {
          type: "boolean",
          description: "Set to true to delete every memory for the current session. Cannot be undone."
        },
      }
    }
  },
];

export class Mem0Provider extends MemoryProvider {
  get name(): string {
    return "mem0";
  }

  is_available(): boolean | Promise<boolean> {
    return true;
  }

  // Per-session prefetch cache: { query, result, done, promise }. A new query
  // for a session overwrites the prior turn's entry.
  private _prefetch = new Map<string, {
    query: string;
    result: string;
    done: boolean;
    promise: Promise<void> | null
  }>();

  /** Fire-and-forget background recall. Idempotent for an in-flight/done
   *  query so on_turn_start + prefetch never double-search. */
  private _startPrefetch(sessionId: string, query: string): void {
    if (!query) return;
    const cur = this._prefetch.get(sessionId);
    if (cur && cur.query === query && (cur.done || cur.promise)) return;
    const entry = {query, result: "", done: false, promise: null as Promise<void> | null};
    this._prefetch.set(sessionId, entry);
    entry.promise = (async () => {
      try {
        entry.result = await buildMemoryContext(sessionId, query, 3);
      } catch {
        entry.result = "";
      } finally {
        entry.done = true;
      }
    })();
  }

  /** Read a completed result for this exact query, or null if not ready /
   *  stale. Non-destructive — the same block is re-injected on every
   *  callModel within the turn (tool loop). */
  private _readPrefetch(sessionId: string, query: string): string | null {
    const cur = this._prefetch.get(sessionId);
    if (!cur || cur.query !== query || !cur.done) return null;
    return cur.result;
  }

  async initialize(sessionId: string, _kwargs?: ProviderKwargs): Promise<void> {
    // Mem0-specific bootstrap: write defaults to ~/.lucky/mem0.json on
    // first boot, then leave existing files alone; data dir + L1
    // MD-notes dir + ollama model pulls. `reporter` (when supplied)
    // drives the spinner sub-rows for the pull progress. Failures
    // degrade — provider is best-effort amplification, never
    // load-bearing.
    loadConfig();
    ensureMem0ConfigOnDisk();
    const dataDir = loadConfig().memory.dataDir;
    if (!existsSync(dataDir)) mkdirSync(dataDir, {recursive: true});
    try {
      ensureNotesDir();
    } catch { /* older build w/o memory-notes — non-fatal */
    }
    ensureOllamaSetup(undefined);
    log.info({sessionId}, "Mem0Provider initialised");
  }

  getToolSchemas(): ToolSchema[] {
    return TOOL_SCHEMAS;
  }

  /** Hermes-style dispatch: provider returns JSON-stringified results. The
   *  loader wraps each schema as a passthrough LangChain tool that calls
   *  back through this method, so a single dispatch covers every tool. */
  async handleToolCall(name: string, args: Record<string, unknown>, kwargs?: ProviderKwargs): Promise<string> {
    const sid = kwargs?.sessionId ?? DEFAULT_SESSION;
    try {
      switch (name) {
        case "memory_search": {
          const query = String(args.query ?? "");
          const limit = args.limit != null ? Number(args.limit) : 5;
          if (!query) return JSON.stringify({ok: false, error: "missing_input", hint: "provide `query`"});
          const r = await searchMemory(sid, query, limit);
          return r.results.length
            ? r.results.map((m) => `[${m.id}] ${m.memory}`).join("\n")
            : "No memories";
        }
        case "memory_add": {
          const batch = Array.isArray(args.contents) ? (args.contents as string[]).map(String).filter(Boolean) : null;
          const single = typeof args.content === "string" && args.content.trim() ? args.content : null;
          if (!batch && !single) {
            return JSON.stringify({
              ok: false,
              error: "missing_input",
              hint: "provide `content` (string) or `contents` (string[])"
            });
          }
          const result = await addMemory(sid, batch ?? single!);
          const ids = result.results.map((r: any) => r.id);
          return JSON.stringify({ok: true, count: ids.length, ids, idsCsv: ids.join(", ")});
        }
        case "memory_update": {
          const id = String(args.id ?? "");
          const content = String(args.content ?? "");
          if (!id) return JSON.stringify({ok: false, error: "missing_input", hint: "provide `id`"});
          if (!content) return JSON.stringify({ok: false, error: "missing_input", hint: "provide `content`"});
          const newId = await updateMemory(sid, id, content);
          return newId
            ? `Memory updated. New ID: ${newId}`
            : JSON.stringify({ok: false, error: "update_failed", hint: "id not found or storage error"});
        }
        case "memory_delete": {
          if (args.all) {
            const ok = await deleteAllMemories(sid);
            return ok ? "All memories for this session deleted" : JSON.stringify({
              ok: false,
              error: "delete_all_failed"
            });
          }
          const ids = Array.isArray(args.ids) ? (args.ids as string[]) : [];
          if (!ids.length) {
            return JSON.stringify({
              ok: false,
              error: "missing_input",
              hint: "provide `ids: string[]` to delete specific entries, or `all: true` to wipe the session"
            });
          }
          const results = await Promise.allSettled(ids.map((id) => deleteMemory(sid, id)));
          const succeeded = results.filter((r) => r.status === "fulfilled" && r.value).length;
          const failed = results.length - succeeded;
          return failed === 0
            ? `Deleted ${succeeded} memor${succeeded === 1 ? "y" : "ies"}: ${ids.join(", ")}`
            : `Deleted ${succeeded}/${results.length}; ${failed} failed (likely already gone): ${ids.join(", ")}`;
        }
        default:
          return JSON.stringify({ok: false, error: "unknown_tool", hint: name});
      }
    } catch (e) {
      return formatError(e);
    }
  }

  getConfigSchema(): ProviderConfigField[] {
    const m = loadMem0Config();
    return [
      {
        key: "dataDir",
        type: "string",
        label: "Data dir",
        default: loadConfig().memory.dataDir,
        hint: "Where mem0 stores its vector DB + history"
      },
      {
        key: "embedder.provider", type: "select", label: "Embedder provider", options: [
          {value: "ollama", label: "Ollama (local)"}, {value: "openai", label: "OpenAI"},
        ], default: m.embedder.provider
      },
      {key: "embedder.model", type: "string", label: "Embedder model", default: m.embedder.model},
      {key: "embedder.baseUrl", type: "string", label: "Embedder base URL", default: m.embedder.baseUrl},
      {
        key: "vectorStore.provider", type: "select", label: "Vector store", options: [
          {value: "memory", label: "In-memory (volatile)"}, {value: "qdrant", label: "Qdrant"},
        ], default: m.vectorStore.provider
      },
      {
        key: "customInstructions",
        type: "string",
        label: "Custom fact-extraction instructions",
        hint: "Appended to the LLM that pulls facts out of turns"
      },
    ];
  }

  async saveConfig(config: Record<string, unknown>, _homeDir: string): Promise<void> {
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

  /** Static instruction block — tells the model the memory tools exist
   *  and to lean on memory_search when the off-path prefetch didn't
   *  surface what a question needs (the prefetch backstop). */
  async system_prompt_block(_kwargs?: ProviderKwargs): Promise<string> {
    return [
      "# Mem0 Memory",
      "Active. You have persistent memory of this user from past conversations.",
      "You should call memory_search before answering anything that could depend on prior context (the user's preferences, facts, history, people, projects, or earlier decisions) — do not rely on the chat window alone, and do not assume you have no memory.",
      "For multi-part or multi-hop questions, run several searches with different wording/angles and follow-up searches on what the first results surface; one search is rarely enough. Keep searching until you have every fact the question needs before you answer.",
      "Tools: memory_search to find memories, memory_add to store facts, memory_update and memory_delete to manage by ID.",
    ].join("\n");
  }

  /** Warm the cache at turn entry so the search has the whole graph-startup
   *  gap to finish before callModel consumes it. */
  async on_turn_start(_turn: number, message: string, kwargs?: ProviderKwargs): Promise<void> {
    if (message && kwargs?.sessionId) this._startPrefetch(kwargs.sessionId, message);
  }

  async prefetch(query: string, kwargs?: ProviderKwargs): Promise<ProviderPrefetch> {
    if (!query) return {};
    const sid = kwargs?.sessionId ?? DEFAULT_SESSION;
    try {
      let block = this._readPrefetch(sid, query);
      if (block === null) {
        this._startPrefetch(sid, query);
        const entry = this._prefetch.get(sid);
        await Promise.race([
          entry?.promise ?? Promise.resolve(),
          new Promise<void>((r) => setTimeout(r, PREFETCH_WAIT_MS)),
        ]);
        block = this._readPrefetch(sid, query);
      }
      // Slow backend: skip injection; memory_search tool remains the backstop.
      return block ? {block} : {};
    } catch (e) {
      log.warn({err: (e as Error).message}, "mem0 prefetch failed");
      return {};
    }
  }

  async sync_turn(userContent: string, assistantContent: string, kwargs?: ProviderKwargs): Promise<void> {
    const sid = kwargs?.sessionId ?? DEFAULT_SESSION;
    try {
      await addMemory(sid, `User: ${userContent}\nAssistant: ${assistantContent}`.slice(0, 4000));
    } catch (e) {
      log.warn({err: (e as Error).message}, "mem0 sync_turn failed");
    }
  }

  async on_memory_write(_action: string, target: "memory" | "user", content: string, kwargs?: ProviderKwargs): Promise<void> {
    const sid = kwargs?.sessionId ?? DEFAULT_SESSION;
    try {
      await addMemory(sid, `${target}: ${content}`.slice(0, 4000));
    } catch (e) {
      log.warn({err: (e as Error).message}, "mem0 on_memory_write failed");
    }
  }

  /** Hermes parity: a pre-compaction notify-only hook. Returns "" (the
   *  summariser ignores the return anyway). Never write here — dumping raw
   *  transcript into mem0's curated fact store pollutes memory_search results.
   *  Extraction runs in on_session_end, fired at compaction before the
   *  transcript is rewritten (hermes commit_memory_session → on_session_end). */
  async on_pre_compress(_messages: Array<Record<string, unknown>>, _kwargs?: ProviderKwargs): Promise<string> {
    return "";
  }

  /** Extraction point (hermes commit_memory_session → on_session_end). Fired at
   *  compaction with the about-to-be-discarded older messages, and at real
   *  session close (no messages → no-op). Extraction-only, never teardown —
   *  mem0 keeps its store on disk. Bounded so a large older slice doesn't flood
   *  the fact store. */
  async on_session_end(messages: Array<Record<string, unknown>>, kwargs?: ProviderKwargs): Promise<void> {
    if (!messages || messages.length < 2) return;
    const sid = kwargs?.sessionId ?? DEFAULT_SESSION;
    const blob = messages.map((m: any) => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n---\n").slice(0, 4000);
    try {
      await addMemory(sid, `[compressed ${messages.length} older messages] ${blob}`);
    } catch (e) {
      log.warn({err: (e as Error).message}, "mem0 on_session_end extraction failed");
    }
  }

  async shutdown(): Promise<void> {
    // No persistent threads / open handles — the module-level `mem` is
    // a lazy client; nothing to flush. Override exists so future
    // background queues (sync thread, prefetch thread in hermes) can
    // hook in without an API change.
  }

  backupPaths(): string[] {
    return [loadConfig().memory.dataDir];
  }

  // ── CRUD (called by `lucky memory *` CLI / TUI `/memory` slash
  //    commands via `getActiveProvider()?.method(ctx, ...)`). Translate
  //    ctx → sessionId and delegate to the module-level CRUD; no
  //    duplicated logic, no `toShape`/filtering differences from the
  //    raw mem0 responses.

  async add(kwargs: ProviderKwargs, content: string | string[], metadata?: Record<string, unknown>): Promise<MemorySearchResult> {
    const sid = kwargs.sessionId ?? DEFAULT_SESSION;
    const inputs = Array.isArray(content) ? content : [content];
    const out: MemoryItemShape[] = [];
    for (const c of inputs) {
      const r = await addMemory(sid, c, metadata as Record<string, any> | undefined);
      for (const m of r.results) out.push(toShape(m));
    }
    return {results: out};
  }

  async search(kwargs: ProviderKwargs, query: string, limit?: number): Promise<MemorySearchResult> {
    const sid = kwargs.sessionId ?? DEFAULT_SESSION;
    if (!query) return {results: []};
    const r = await searchMemory(sid, query, limit);
    return {results: r.results.map(toShape)};
  }

  async get(_kwargs: ProviderKwargs, id: string): Promise<MemoryItemShape | null> {
    const m = await getMemory(id);
    return m ? toShape(m) : null;
  }

  async history(_kwargs: ProviderKwargs, id: string): Promise<unknown[]> {
    return await getMemoryHistory(id);
  }

  async list(kwargs: ProviderKwargs, limit?: number): Promise<MemorySearchResult> {
    const sid = kwargs.sessionId ?? DEFAULT_SESSION;
    const r = await listMemory(sid, limit);
    return {results: r.results.map(toShape)};
  }

  async update(kwargs: ProviderKwargs, id: string, content: string, metadata?: Record<string, unknown>): Promise<string> {
    const sid = kwargs.sessionId ?? DEFAULT_SESSION;
    return await updateMemory(sid, id, content, metadata as Record<string, any> | undefined);
  }

  async delete(kwargs: ProviderKwargs, id: string): Promise<boolean> {
    const sid = kwargs.sessionId ?? DEFAULT_SESSION;
    return await deleteMemory(sid, id);
  }

  async deleteAll(kwargs: ProviderKwargs): Promise<boolean> {
    const sid = kwargs.sessionId ?? DEFAULT_SESSION;
    return await deleteAllMemories(sid);
  }
}

// ── Registry ──────────────────────────────────────────────────────
// The default export is a Mem0Provider instance. The plugin loader
// discovers this module via src/plugins/memory/mem0/plugin.yaml (read by
// readPluginManifest, same code path as any plugin), imports the entry,
// duck-types it as a MemoryProvider, and calls registerProvider. Builtins
// and external plugins share one flat registry keyed by provider.name();
// the last writer wins, so a plugin can override mem0 without forking.
//
//   External provider plugin (Hermes / Honcho / Hindsight / …):
//     export default new HermesProvider();   // discovered like mem0
export default new Mem0Provider();
