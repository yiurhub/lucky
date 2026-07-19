import { join } from "path";
import { existsSync } from "fs";
import { readFile, readdir, writeFile, rm, mkdir } from "fs/promises";
import { z } from "zod";
import { getLuckyDir, loadConfig } from "@/config/index.js";
import { getEffectiveModelConfig } from "@/services/providers.js";
import { getAgentState } from "@/agents/index.js";
import { getMsgType } from "@/agents/nodes.js";
import { decodeCheckpoint } from "@/agents/checkpoint.js";
import { countTokens } from "@/utils/token-utils.js";
import { cachedByMtimes, invalidate } from "@/services/cache.js";
import { inflateMessages, isMediaBlock, pickData } from "@/services/blobs.js";

export const SessionConfigSchema = z.object({
  id: z.string(),
  persona: z.string().default("lucky"),
  model: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type SessionConfig = z.infer<typeof SessionConfigSchema>;

const SESSIONS_DIR = join(getLuckyDir(), "sessions");
const sessionDir = (id: string) => join(SESSIONS_DIR, id);
const configFile = (id: string) => join(sessionDir(id), "session.json");
// Shared append-only user-input log across all sessions; TUI owns lifecycle.
const HISTORY_FILE = join(SESSIONS_DIR, "history.jsonl");

async function ensureDir() { if (!existsSync(SESSIONS_DIR)) await mkdir(SESSIONS_DIR, { recursive: true }); }

/** Idempotent: a re-create returns the existing config without clobbering createdAt. */
export async function createSession(sessionId: string, persona?: string, model?: string): Promise<SessionConfig> {
  const existing = await getSession(sessionId);
  if (existing) {
    invalidateCacheFor(existing.config.id);
    return existing.config;
  }
  await ensureDir();
  const sid = sessionId || crypto.randomUUID();
  const now = Date.now();
  await mkdir(sessionDir(sid), { recursive: true });
  const config = SessionConfigSchema.parse({
    id: sid,
    persona: persona || "lucky",
    // Empty = follow the global default (config.defaults.model.primary) via
    // resolveModelId. Only pin a concrete model when the caller explicitly
    // chose one, so switching the default in Providers takes effect at once.
    model: model || "",
    createdAt: now,
    updatedAt: now,
  });
  await writeFile(configFile(sid), JSON.stringify(config, null, 2));
  return config;
}

/** Set the per-session model. Writes session.json + invalidates the cached
 *  stats snapshot so the next computeSessionStats() reads the new model.
 *  Returns false if the session id is unknown. The new model takes effect
 *  on the NEXT invoke (the in-flight LLM call, if any, finishes with the
 *  old model). */
export async function setSessionModel(sessionId: string, modelId: string): Promise<boolean> {
  const s = await getSession(sessionId);
  if (!s) return false;
  s.config.model = modelId;
  s.config.updatedAt = Date.now();
  await writeFile(configFile(sessionId), JSON.stringify(s.config, null, 2));
  invalidateCacheFor(sessionId);
  return true;
}

export async function getSession(id: string): Promise<{ config: SessionConfig } | null> {
  try {
    const raw = await readFile(configFile(id), "utf-8");
    return { config: SessionConfigSchema.parse(JSON.parse(raw)) };
  } catch { return null; }
}

export async function listSessions(): Promise<SessionConfig[]> {
  try {
    const entries = await readdir(SESSIONS_DIR, { withFileTypes: true });
    const dirs = entries.filter((d) => d.isDirectory());
    const rows = await Promise.all(
      dirs.map(async (d) => {
        try {
          const raw = await readFile(configFile(d.name), "utf-8");
          return SessionConfigSchema.parse(JSON.parse(raw));
        } catch { return null; }
      }),
    );
    return rows.filter((r): r is SessionConfig => r !== null);
  } catch { return []; }
}

export async function getOrCreateSession(id: string): Promise<SessionConfig> {
  return (await getSession(id))?.config || (await createSession(id));
}

export async function deleteSession(id: string): Promise<boolean> {
  try {
    // Close SqliteSaver's handle first — on Windows an open SQLite file
    // locks the dir and rm returns EBUSY even with force:true.
    try {
      const { getCheckpointer } = await import("@/agents/checkpoint.js");
      await getCheckpointer().deleteThread(id);
    } catch { /* agent cold — fine */ }
    // Drop the cache BEFORE rm: deleteThread already wiped the checkpoint
    // rows, so if rm then fails (locked file on Windows) a stale cached
    // transcript must not mask the now-empty store.
    invalidateCacheFor(id);
    await rm(sessionDir(id), { recursive: true, force: true });
    try {
      const { removeSessionFileHistory } = await import("@/services/filesystem.js");
      await removeSessionFileHistory(id);
    } catch { /* file-history may not exist for this session */ }
    try {
      const { fireSessionEnd, kwargsFrom } = await import("@/services/providers/memory/hooks.js");
      void fireSessionEnd(kwargsFrom({ sessionId: id }));
    } catch {}
    return true;
  } catch { return false; }
}

/** Wipe a session's checkpoint history + file-history snapshots; session.json
 *  is kept so the row reappears. The shared history.jsonl is intentionally left
 *  intact (audit log, not conversation state). Used by /clear and by agent
 *  delete for sessions that can't be rm'd (shared / active / main). */
export async function resetSession(id: string): Promise<boolean> {
  const session = await getSession(id);
  if (!session) return false;
  try {
    const { getCheckpointer } = await import("@/agents/checkpoint.js");
    await getCheckpointer().deleteThread(id);
  } catch { /* agent cold — checkpoint may not exist yet, that's fine */ }
  invalidateCacheFor(id);
  try {
    const { removeSessionFileHistory } = await import("@/services/filesystem.js");
    await removeSessionFileHistory(id);
  } catch { /* file-history may not exist for this session */ }
  try {
    const { fireSessionEnd, kwargsFrom } = await import("@/services/providers/memory/hooks.js");
    void fireSessionEnd(kwargsFrom({ sessionId: id }));
  } catch {}
  return true;
}

function invalidateCacheFor(id: string): void {
  invalidate(`full:${id}`);
  invalidate(`hist:${id}`);
  invalidate(`stats:${id}:h`);
  invalidate(`stats:${id}:n`);
  invalidate(`archive:${id}:i`);
  invalidate(`archive:${id}:n`);
}

/** Permanently delete one message from a session: drop it from the live LLM
 *  context (latest checkpoint) AND from the permanent `messages` archive + FTS
 *  sidecars so /history and search stop returning it. The checkpoint edit goes
 *  through `RemoveMessage` — LangGraph's sanctioned delete, applied by the
 *  addMessages reducer without a model turn — so a later turn no longer sees
 *  the removed message. The archive is append-only, so updateState alone leaves
 *  the row behind; the direct DELETE closes that gap. Best-effort throughout:
 *  a cold agent / missing table degrades to "removed where it exists". */
export async function deleteSessionMessage(sessionId: string, msgId: string): Promise<boolean> {
  if (!msgId) return false;
  try {
    const { updateAgentState } = await import("@/agents/index.js");
    const { RemoveMessage } = await import("@langchain/core/messages");
    await updateAgentState(sessionId, { messages: [new RemoveMessage({ id: msgId })] });
  } catch { /* agent cold / id absent in checkpoint — archive pass still runs */ }
  const dbPath = join(SESSIONS_DIR, sessionId, "checkpoints.db");
  if (existsSync(dbPath)) {
    try {
      const mod = await import("better-sqlite3");
      const Database = (mod as unknown as { default?: unknown }).default ?? mod;
      const db = new (Database as new (p: string) => any)(dbPath);
      try {
        db.prepare("DELETE FROM messages WHERE thread_id = ? AND message_id = ?").run(sessionId, msgId);
        for (const t of ["messages_fts", "messages_fts_trigram"]) {
          try { db.prepare(`DELETE FROM ${t} WHERE thread_id = ? AND message_id = ?`).run(sessionId, msgId); } catch { /* sidecar table may not exist on a cold db */ }
        }
      } finally {
        db.close();
      }
    } catch { /* db unreadable / locked — best-effort */ }
  }
  invalidateCacheFor(sessionId);
  return true;
}

export async function appendHistory(sessionId: string, input: string): Promise<void> {
  try {
    await ensureDir();
    await writeFile(HISTORY_FILE, JSON.stringify({ sessionId, input, timestamp: Date.now() }) + "\n", { flag: "a" });
  } catch {}
}

export async function loadHistory(sessionId: string, limit = 50): Promise<string[]> {
  try {
    if (!existsSync(HISTORY_FILE)) return [];
    const text = (await readFile(HISTORY_FILE, "utf-8")).trim();
    if (!text) return [];
    const lines = text.split("\n").filter(Boolean);
    // Keep newest entries last to match TUI's "↑ walks backward" expectation.
    const filtered: string[] = [];
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        if (row?.sessionId === sessionId && typeof row.input === "string") filtered.push(row.input);
      } catch { /* skip malformed lines */ }
    }
    return filtered.slice(-limit);
  } catch { return []; }
}

/** Renderer-facing shape for one message in a session's full conversation.
 *  Keep stable — SessionDetail modal consumes this directly. */
/** A recovered file/image attachment on a stored message — mirrors the
 *  renderer's AgentAttachment so /history can rehydrate the same thumbnails
 *  the live send path renders. `dataUrl` is the inflated blob bytes. */
export interface SessionAttachment {
  id: string;
  name: string;
  kind: "image" | "file";
  dataUrl: string;
  size: number;
}

export interface SessionMessage {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  /** Inflated image/media blocks — only populated on the /history inflate
   *  path, where BlobRefs have been resolved back to data URLs. */
  attachments?: SessionAttachment[];
  toolName?: string;
  /** Arguments the caller passed to the tool (the assistant's
   *  `tool_calls[i].args`), resolved via the tool-call index so a historic
   *  tool row rehydrates its Input (path / old_string / new_string …) without
   *  the result row having to carry them. */
  toolArgs?: unknown;
  /** Reasoning text recovered from the assistant's content blocks (Anthropic
   *  `{type:"thinking"}` blocks). Surfaces as the agent-panel's ThinkingBlock
   *  on reload, so a historic turn shows its chain-of-thought the same way the
   *  live stream did. Empty when the model didn't emit reasoning or the
   *  provider routed it through `additional_kwargs.reasoning_content` (that
   *  path is not re-derivable from the archived shape — see extractReasoning). */
  reasoning?: string;
  /** Rendered as a folded "summary" card instead of a regular user turn. */
  kind?: "compaction_summary";
  /** Message counts before/after compaction (only on compaction_summary rows). */
  before?: number;
  after?: number;
  /** Best-effort BPE estimate, display-only. */
  tokenCount: number;
  /** Real token count from `usage_metadata.total_tokens` (assistant only). */
  usageTokens?: number;
  /** Completion tokens from `usage_metadata.output_tokens`. */
  outputTokens?: number;
  /** Input tokens from `usage_metadata.input_tokens`; the latest assistant's value
   *  is the current context size at rest. */
  inputTokens?: number;
  /** Prompt-cache reads from `input_token_details.cache_read`. */
  cacheRead?: number;
  /** Prompt-cache writes from `input_token_details.cache_creation`. */
  cacheWrite?: number;
  /** Unix ms; falls back to checkpoint-read time when BaseMessage has none. */
  createdAt: number;
  /** Model identifier from `response_metadata.model_name` (assistant only). */
  modelName?: string;
}

/** Per-message BPE token estimate; renderer uses it for timeline badges.
 *  Current-context-size uses the provider's `input_tokens` from the latest assistant. */
function estimateTokens(s: string): number {
  return countTokens(s);
}

/** Read the full conversation from the LATEST checkpoint for the given session.
 *  Source of truth for SessionDetail view. Post-compaction messages are gone here;
 *  use `loadAllHistoricalMessages` for compaction-immutable totals. */
export async function loadFullMessages(sessionId: string): Promise<SessionMessage[]> {
  // Cache key on .db only — SQLite rewrites -wal on every checkpoint, so its
  // mtime shifts on writes unrelated to the caller; .db mtime is the stable signal.
  const files = [join(SESSIONS_DIR, sessionId, "checkpoints.db")];
  return cachedByMtimes(`full:${sessionId}`, files, async () => {
    const dbPath = join(SESSIONS_DIR, sessionId, "checkpoints.db");
    if (!existsSync(dbPath)) return [];
    return readLatestCheckpointMessagesFromSqlite(dbPath, sessionId);
  });
}

/** Single-row reader for the latest checkpoint's `channel_values.messages`.
 *  Used by the live SessionDetail view (current state, post any compaction). */
async function readLatestCheckpointMessagesFromSqlite(dbPath: string, threadId: string): Promise<SessionMessage[]> {
  const mod = await import("better-sqlite3");
  const Database = (mod as unknown as { default?: unknown }).default ?? mod;
  const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
  try {
    const row = db.prepare(
      `SELECT checkpoint FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
    ).get(threadId) as { checkpoint: string } | undefined;
    if (!row) return [];
    let cp: any;
    try { cp = decodeCheckpoint(row.checkpoint); } catch { return []; }
    const raw = cp?.channel_values?.messages;
    const messages: unknown[] = Array.isArray(raw) ? raw : [];
    if (messages.length === 0) return [];
    const toolCallIndex = buildToolCallIndex(messages);
    const fallback = Date.now();
    return messages.map((raw, i) => normalizeMessage(raw, i, fallback, toolCallIndex));
  } finally {
    db.close();
  }
}

/** Walk every checkpoint ever written and union messages, deduped by id.
 *  Survives compaction (older checkpoints keep their AI messages + usage_metadata).
 *  Reads SQLite directly to avoid LangGraph hydration blowing up the heap;
 *  merges non-pruned checkpoints with stubs from `usage_log` post-prune. */
export async function loadAllHistoricalMessages(sessionId: string): Promise<SessionMessage[]> {
  const dir = join(SESSIONS_DIR, sessionId);
  const dbPath = join(dir, "checkpoints.db");
  const files = [dbPath];
  return cachedByMtimes(`hist:${sessionId}`, files, async () => {
    if (!existsSync(dbPath)) return [];
    return readAllCheckpointMessagesFromSqlite(dbPath, sessionId);
  });
}

/** Complete transcript from the permanent `messages` archive: every message
 *  ever seen, deduped by id, full content, in first-seen (rowid) order. This
 *  is what the session-detail / `/history` view shows — it survives compaction
 *  and checkpoint pruning. Falls back to the latest checkpoint window when the
 *  archive is empty (a brand-new session before its first sync). */
export async function loadArchivedMessages(sessionId: string, opts?: { inflate?: boolean }): Promise<SessionMessage[]> {
  const dbPath = join(SESSIONS_DIR, sessionId, "checkpoints.db");
  const inflate = !!opts?.inflate;
  return cachedByMtimes(`archive:${sessionId}:${inflate ? "i" : "n"}`, [dbPath], async () => {
    if (!existsSync(dbPath)) return [];
    const mod = await import("better-sqlite3");
    const Database = (mod as unknown as { default?: unknown }).default ?? mod;
    const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
    const raws: unknown[] = [];
    try {
      const rows = db.prepare(
        `SELECT message FROM messages WHERE thread_id = ? ORDER BY rowid ASC`,
      ).all(sessionId) as Array<{ message: Buffer | string }>;
      for (const r of rows) { try { raws.push(decodeCheckpoint(r.message)); } catch { /* skip corrupt row */ } }
    } catch { /* archive table absent on legacy dbs — fall back below */ } finally { db.close(); }
    if (raws.length === 0) return readLatestCheckpointMessagesFromSqlite(dbPath, sessionId);
    // Resolve BlobRefs back to real bytes (images → data URLs, large tool/text
    // → original content) BEFORE normalising — /history is the only reader that
    // shows stored content, and it must match what the LLM saw on the read path.
    const rows = inflate ? await inflateMessages(sessionId, raws) : raws;
    const toolCallIndex = buildToolCallIndex(raws);
    const fallback = Date.now();
    return rows.map((raw, i) => normalizeMessage(raw, i, fallback, toolCallIndex, inflate ? { extractMedia: true } : undefined));
  });
}

/** Read every checkpoint row and union `channel_values.messages`, deduped by id.
 *  Merges non-pruned checkpoints (full content) with usage_log stubs (carried usage
 *  metadata for assistant turns whose parent checkpoint was pruned). */
async function readAllCheckpointMessagesFromSqlite(dbPath: string, threadId: string): Promise<SessionMessage[]> {
  const mod = await import("better-sqlite3");
  const Database = (mod as unknown as { default?: unknown }).default ?? mod;
  const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
  try {
    const all: { msg: SessionMessage; ts: number }[] = [];
    const rows = db.prepare(
      `SELECT checkpoint, created_at FROM checkpoints
       WHERE thread_id = ? AND checkpoint IS NOT NULL
       ORDER BY created_at ASC`,
    ).all(threadId) as Array<{ checkpoint: string; created_at: number }>;
    for (const row of rows) {
      let cp: any;
      try { cp = decodeCheckpoint(row.checkpoint); } catch { continue; }
      const rawMsgs = cp?.channel_values?.messages;
      const messages: unknown[] = Array.isArray(rawMsgs) ? rawMsgs : [];
      if (messages.length === 0) continue;
      const toolCallIndex = buildToolCallIndex(messages);
      const fallback = Date.now();
      messages.forEach((raw, i) => {
        const msg = normalizeMessage(raw, i, fallback, toolCallIndex);
        all.push({ msg, ts: msg.createdAt });
      });
    }
    // Hydrate pruned assistant turns from usage_log so cumulative counters stay accurate.
    const usageRows = db.prepare(
      `SELECT message_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write
       FROM usage_log WHERE thread_id = ? ORDER BY created_at ASC`,
    ).all(threadId) as Array<{
      message_id: string;
      created_at: number;
      total_tokens: number | null;
      input_tokens: number | null;
      output_tokens: number | null;
      cache_read: number | null;
      cache_write: number | null;
    }>;
    for (const u of usageRows) {
      const ts = u.created_at;
      const stub: SessionMessage = {
        id: u.message_id,
        role: "assistant",
        content: "",
        tokenCount: 0,
        createdAt: ts,
        ...(u.total_tokens != null ? { usageTokens: u.total_tokens } : {}),
        ...(u.output_tokens != null ? { outputTokens: u.output_tokens } : {}),
        ...(u.input_tokens != null ? { inputTokens: u.input_tokens } : {}),
        ...(u.cache_read != null ? { cacheRead: u.cache_read } : {}),
        ...(u.cache_write != null ? { cacheWrite: u.cache_write } : {}),
      };
      all.push({ msg: stub, ts });
    }
    all.sort((a, b) => a.ts - b.ts);
    const byId = new Map<string, SessionMessage>();
    for (const { msg } of all) {
      const existing = byId.get(msg.id);
      // Prefer the full-content version; only fall back to stub when no in-checkpoint copy survived.
      if (!existing || (existing.content === "" && msg.content !== "")) {
        byId.set(msg.id, msg);
      }
    }
    return [...byId.values()];
  } finally {
    db.close();
  }
}

/** Aggregate stats for a session.
 *  `historical=false` → latest-checkpoint snapshot (used by list endpoint).
 *  `historical=true`  → sums tokensByRole/cacheRead/cacheWrite across every
 *  checkpoint written, surviving compaction (used by single-session endpoint).
 *  Returns null when the session dir is gone. */
export interface SessionStats {
  id: string;
  modelId: string;
  contextWindow: number;
  maxTokens: number;
  currentTokens: number;
  /** Fraction of the context window used at the most recent call. 0..1. */
  usage: number;
  byRole: { user: number; assistant: number; tool: number; system: number };
  tokensByRole: { input: number; output: number };
  cacheRead: number;
  cacheWrite: number;
  /** Total cost in USD (historical only, based on model's cost table). */
  cost?: number;
}

export async function computeSessionStats(id: string, historical = true): Promise<SessionStats | null> {
  const session = await getSession(id);
  if (!session) return null;
  const dir = sessionDir(id);
  const files = [
    configFile(id),
    join(dir, "checkpoints.db"),
  ];
  return cachedByMtimes(`stats:${id}:${historical ? "h" : "n"}`, files, async () => {
    // Effective model: a session with an empty model follows the global
    // default, so resolve it the same way resolveModelId does for the LLM.
    const modelId = session.config.model || loadConfig().defaults?.model?.primary || "";
    const cfg = getEffectiveModelConfig(modelId);
    const contextWindow = cfg?.model.contextWindow ?? 0;
    const maxTokens = cfg?.model.maxTokens ?? 0;

    const currentMessages = await loadFullMessages(id);
    const byRole = { user: 0, assistant: 0, tool: 0, system: 0 };
    for (const m of currentMessages) {
      byRole[m.role] = (byRole[m.role] ?? 0) + 1;
    }
    // Skip mid-stream chunks (inputTokens undefined) and duplicate-zero
    // streaming chunks; the parent AIMessage carries the real number.
    let currentTokens = 0;
    for (let i = currentMessages.length - 1; i >= 0; i--) {
      const m = currentMessages[i];
      if (m.role === "assistant" && typeof m.inputTokens === "number" && m.inputTokens > 0) {
        currentTokens = m.inputTokens;
        break;
      }
    }
    if (currentTokens === 0) {
      for (const m of currentMessages) {
        if (typeof m.tokenCount === "number") currentTokens += m.tokenCount;
      }
    }

    // `inputTokens` is the cumulative TOTAL (input+output) — kept this way so
    // the list ring matches /:id/history.totalTokens (ring invariant). Cost
    // must NOT use it: charging (input+output) at the input rate double-counts
    // every output token. `costInputTokens` is the true prompt input for costing.
    let inputTokens = 0;
    let costInputTokens = 0;
    let outputTokens = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    if (historical) {
      const agg = aggregateUsage(await loadAllHistoricalMessages(id));
      if (agg) {
        inputTokens = agg.total;
        costInputTokens = agg.input > 0 ? agg.input : Math.max(0, agg.total - agg.output);
        outputTokens = agg.output;
        cacheRead = agg.cacheRead;
        cacheWrite = agg.cacheWrite;
      }
    }

    // Calculate cost using the model's cost table (historical only).
    // non-cached input = true input − cache_read (cache_read is a subset of
    // input on OpenAI-compatible providers). Mirrors usage.ts foldMessages.
    let cost: number | undefined = undefined;
    if (historical && costInputTokens > 0) {
      const modelCost = cfg?.model.cost;
      if (modelCost) {
        const nonCachedInput = Math.max(0, costInputTokens - cacheRead);
        cost = (nonCachedInput * modelCost.input + outputTokens * (modelCost.output ?? 0) + cacheRead * (modelCost.cacheRead ?? 0) + cacheWrite * (modelCost.cacheWrite ?? 0)) / 1_000_000;
      }
    }

    return {
      id,
      modelId,
      contextWindow,
      maxTokens,
      currentTokens,
      usage: contextWindow > 0 ? currentTokens / contextWindow : 0,
      byRole,
      tokensByRole: { input: inputTokens, output: outputTokens },
      cacheRead,
      cacheWrite,
      cost,
    };
  });
}

/** Pull a tool call's arguments out of either shape LangChain persists: the
 *  parsed `args` object on `AIMessage.tool_calls`, or the raw OpenAI
 *  `function.arguments` JSON string under `additional_kwargs`. */
function extractToolArgs(tc: { args?: unknown; function?: { arguments?: unknown } } | undefined): unknown {
  if (!tc) return undefined;
  if (tc.args !== undefined) return tc.args;
  const fn = tc.function;
  if (typeof fn?.arguments === "string") {
    try { return JSON.parse(fn.arguments); } catch { return fn.arguments; }
  }
  return fn?.arguments;
}

/** Index assistant `tool_calls[i].id → { name, args }` so subsequent
 *  ToolMessages can resolve both their tool name and the args the caller
 *  passed via `tool_call_id` after the checkpoint round-trip. */
function buildToolCallIndex(messages: unknown[]): Map<string, { name: string; args?: unknown }> {
  const idx = new Map<string, { name: string; args?: unknown }>();
  if (!Array.isArray(messages)) return idx;
  for (const raw of messages) {
    const m = raw as {
      type?: string;
      tool_calls?: Array<{ id?: string; name?: string; args?: unknown; function?: { name?: string; arguments?: unknown } }>;
      additional_kwargs?: {
        tool_calls?: Array<{ id?: string; name?: string; args?: unknown; function?: { name?: string; arguments?: unknown } }>;
      };
    };
    if (normaliseRole(m.type) !== 'assistant') continue;
    const tcs = m.tool_calls ?? m.additional_kwargs?.tool_calls ?? [];
    for (const tc of tcs) {
      const name = tc?.name ?? tc?.function?.name;
      if (tc?.id && name) idx.set(tc.id, { name, args: extractToolArgs(tc) });
    }
  }
  return idx;
}

/** Stable message id from a raw LangChain message. Avoid the raw checkpoint's
 *  top-level `id` (it's the CLASS IDENTIFIER on `{lc:1,...}` dicts, which collides
 *  across ToolMessages without explicit ids); read `kwargs.id` / `m.id` instead. */
function extractMessageId(m: { id?: string | string[]; kwargs?: { id?: string }; lc_kwargs?: { id?: string } | { name?: string; tool_call_id?: string; content?: unknown } }, i: number): string {
  const kwargsId = m.kwargs?.id ?? (m.lc_kwargs && "id" in m.lc_kwargs ? m.lc_kwargs.id : undefined);
  if (typeof kwargsId === "string" && kwargsId.length > 0) return kwargsId;
  if (typeof m.id === "string" && m.id.length > 0) return m.id;
  return `msg_${i}`;
}

/** Map a single LangChain BaseMessage to the renderer-facing SessionMessage shape. */
function normalizeMessage(raw: unknown, i: number, fallbackTs: number, toolCallIndex: Map<string, { name: string; args?: unknown }>, opts?: { extractMedia?: boolean }): SessionMessage {
  const m = raw as {
    type?: string;
    role?: string;
    content?: unknown;
    name?: string;
    lc_kwargs?: { name?: string; tool_call_id?: string; content?: unknown };
    kwargs?: { content?: unknown; id?: string; name?: string; tool_call_id?: string; tool_calls?: unknown[]; additional_kwargs?: { createdAt?: number; tool_calls?: unknown[] } };
    tool_call_id?: string;
    tool_calls?: Array<{ id?: string; name?: string; args?: unknown }>;
    id?: string | string[];
    additional_kwargs?: {
      tool_calls?: Array<{ id?: string; name?: string; args?: unknown }>;
      createdAt?: number;
    };
  };
  const role = normaliseRole(getMsgType(m));
  // Content lives at m.content on live BaseMessage but at m.kwargs.content on
  // raw {lc:1,...} dicts from SQLite; fall through both shapes.
  const rawContent = m.content ?? m.kwargs?.content ?? m.lc_kwargs?.content;
  const content = extractContent(rawContent);
  // On the /history inflate path the BlobRefs are already resolved to data
  // URLs — surface image blocks as attachments so the renderer rehydrates the
  // same thumbnails the live send path shows. Off-path (stats/usage) this is
  // skipped: content there still carries raw BlobRef strings and counting
  // them as media would be wrong.
  const attachments = opts?.extractMedia ? extractAttachments(rawContent) : undefined;
  // Recover Anthropic reasoning blocks. Only meaningful on assistant rows —
  // user / tool / system rows don't carry chain-of-thought. Walked on every
  // path (inflate and non-inflate) so the agent-panel's thinking block rehydrates
  // from a checkpoint cache miss too, not only from the archive.
  const reasoning = role === "assistant" ? extractReasoning(rawContent) : undefined;
  const tcId = m.tool_call_id ?? m.lc_kwargs?.tool_call_id ?? m.kwargs?.tool_call_id;
  const tcEntry = tcId ? toolCallIndex.get(tcId) : undefined;
  const toolName = m.name
    ?? m.kwargs?.name
    ?? m.lc_kwargs?.name
    ?? m.tool_calls?.[0]?.name
    ?? m.additional_kwargs?.tool_calls?.[0]?.name
    ?? (m.kwargs?.additional_kwargs?.tool_calls?.[0] as { name?: string } | undefined)?.name
    ?? tcEntry?.name;
  // Args only travel on the assistant's tool_calls; the result row resolves
  // them back via the index so the historic card shows its Input.
  const toolArgs = role === "tool"
    ? (tcEntry?.args ?? extractToolArgs(m.tool_calls?.[0] ?? m.additional_kwargs?.tool_calls?.[0]))
    : undefined;
  const usage = extractUsage(raw);
  // Prefer explicit stamp at message creation; without it, checkpoint reads can
  // re-interpret old messages as just-landed and the usage panel mis-buckets them.
  // Stamp lives at m.additional_kwargs on live BaseMessage, m.kwargs.additional_kwargs on raw {lc:1,...}.
  const ak = m.additional_kwargs ?? (m as { kwargs?: { additional_kwargs?: { createdAt?: number } } }).kwargs?.additional_kwargs ?? {};
  const explicitTs = ak.createdAt;
  const createdAt = typeof explicitTs === "number" && explicitTs > 0
    ? explicitTs
    : (raw as { createdAt?: number })?.createdAt ?? fallbackTs;
  // Surface the compaction_summary kind so the renderer doesn't have to grep content.
  const rawKind = (ak as any).kind;
  const kind = rawKind === "compaction_summary" ? "compaction_summary" as const : undefined;
  const before = (ak as any).before;
  const after = (ak as any).after;
  return {
    id: extractMessageId(m, i),
    role,
    content,
    toolName: role === "tool" ? toolName : undefined,
    toolArgs: role === "tool" ? toolArgs : undefined,
    tokenCount: estimateTokens(content),
    createdAt,
    ...(kind ? { kind } : {}),
    ...(typeof before === "number" ? { before } : {}),
    ...(typeof after === "number" ? { after } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(usage.usageTokens !== undefined ? { usageTokens: usage.usageTokens } : {}),
    ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage.cacheRead !== undefined ? { cacheRead: usage.cacheRead } : {}),
    ...(usage.cacheWrite !== undefined ? { cacheWrite: usage.cacheWrite } : {}),
    ...(usage.modelName ? { modelName: usage.modelName } : {}),
  };
}

/** Shape of LangChain's `usage_metadata` on AI responses. Returns `undefined` rather
 *  than 0 when absent so callers can distinguish "no data" from "zero cache". */
interface UsageMeta {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_token_details?: { cache_read?: number; cache_creation?: number };
  output_token_details?: Record<string, number>;
}

/** Pull real token usage + cache fields from `usage_metadata` and model name from `response_metadata`. Returns only
 *  fields actually present so callers can fall back to the length-based estimate.
 *  Latest assistant's inputTokens IS the current context size at rest. */
function extractUsage(raw: unknown): { usageTokens?: number; outputTokens?: number; inputTokens?: number; cacheRead?: number; cacheWrite?: number; modelName?: string } {
  // {lc:1, kwargs:{usage_metadata}} dicts nest inside kwargs; live BaseMessage exposes at top.
  const r = raw as { usage_metadata?: UsageMeta; kwargs?: { usage_metadata?: UsageMeta; response_metadata?: { model_name?: string } }; response_metadata?: { model_name?: string } };
  const um = r.usage_metadata ?? r.kwargs?.usage_metadata;
  const rm = r.response_metadata ?? r.kwargs?.response_metadata;
  if (!um) return {};
  const total = um.total_tokens ?? (um.input_tokens ?? 0) + (um.output_tokens ?? 0);
  const inputTokens = um.input_tokens ?? (typeof um.total_tokens === "number" && typeof um.output_tokens === "number"
    ? um.total_tokens - um.output_tokens
    : undefined);
  const modelName = rm?.model_name;
  return {
    ...(total > 0 ? { usageTokens: total } : {}),
    ...(um.output_tokens !== undefined ? { outputTokens: um.output_tokens } : {}),
    ...(typeof inputTokens === "number" ? { inputTokens } : {}),
    ...(um.input_token_details?.cache_read ? { cacheRead: um.input_token_details.cache_read } : {}),
    ...(um.input_token_details?.cache_creation ? { cacheWrite: um.input_token_details.cache_creation } : {}),
    ...(modelName ? { modelName } : {}),
  };
}

function normaliseRole(t: string | undefined): SessionMessage["role"] {
  switch (t) {
    case "human": case "user": return "user";
    case "ai": case "assistant": return "assistant";
    case "tool": return "tool";
    default: return "system";
  }
}

/** Sum every assistant message's usage fields. `total` = sum of
 *  `usageTokens` (= provider total_tokens per turn); used by both
 *  stats aggregation and the propagated message written back to the
 *  user session after a delegated run. Returns undefined when no
 *  assistant reported any usage. */
export function aggregateUsage(msgs: SessionMessage[]): {
  input: number; output: number; total: number; cacheRead: number; cacheWrite: number;
} | undefined {
  let input = 0, output = 0, total = 0, cacheRead = 0, cacheWrite = 0;
  let seen = false;
  for (const m of msgs) {
    if (m.role !== "assistant") continue;
    if (typeof m.usageTokens === "number") { total += m.usageTokens; seen = true; }
    if (typeof m.inputTokens === "number") { input += m.inputTokens; seen = true; }
    if (typeof m.outputTokens === "number") { output += m.outputTokens; seen = true; }
    if (typeof m.cacheRead === "number") { cacheRead += m.cacheRead; seen = true; }
    if (typeof m.cacheWrite === "number") { cacheWrite += m.cacheWrite; seen = true; }
  }
  return seen ? { input, output, total, cacheRead, cacheWrite } : undefined;
}

/** BaseMessage.content is `string | Array<{ type, text?, ... }>`. */
function extractContent(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => {
        if (typeof part === "string") return part;
        const p = part as { type?: string; text?: string };
        return p.type === "text" ? (p.text ?? "") : "";
      })
      .join("");
  }
  return "";
}

/** Pull reasoning text out of a content array. Anthropic ships it as content
 *  blocks with `{type: "thinking", text: ...}` (or `{type: "thinking", thinking: ...}`
 *  depending on the LangChain version); OpenAI-compatible providers (minimax /
 *  o-series / deepseek-r1) stream it through `additional_kwargs.reasoning_content`
 *  — that path is handled in the LLM emission layer (agents/index.ts) and is
 *  not re-derivable from the archived message shape, so this walker only covers
 *  the block-form reasoning. The walker tolerates both spellings so a future
 *  LangChain upgrade doesn't strand archived reasoning. */
function extractReasoning(c: unknown): string {
  if (!Array.isArray(c)) return "";
  let out = "";
  for (const part of c) {
    if (typeof part === "string") continue;
    const p = part as { type?: string; text?: string; thinking?: string };
    if (p.type !== "thinking") continue;
    out += typeof p.text === "string" ? p.text
      : typeof p.thinking === "string" ? p.thinking
        : "";
  }
  return out;
}

/** File extension for a mime type, for synthesising attachment filenames on
 *  messages that lost their original name in storage. */
function mimeExt(mime?: string): string {
  const base = (mime ?? "").split(";")[0].trim().toLowerCase();
  if (base === "image/png") return ".png";
  if (base === "image/jpeg" || base === "image/jpg") return ".jpg";
  if (base === "image/gif") return ".gif";
  if (base === "image/webp") return ".webp";
  if (base === "image/svg+xml") return ".svg";
  return base.startsWith("image/") ? ".bin" : "";
}

/** Pull image/media blocks out of (already-inflated) multimodal content into
 *  the attachment shape the renderer renders. Reuses blobs' block walkers so
 *  every provider shape (OpenAI image_url, Anthropic source, …) is covered. */
function extractAttachments(c: unknown): SessionAttachment[] {
  if (!Array.isArray(c)) return [];
  const out: SessionAttachment[] = [];
  c.forEach((block, i) => {
    if (!isMediaBlock(block)) return;
    const field = pickData(block);
    if (!field) return;
    const dataUrl = field.inflateAs === "dataUrl"
      ? field.value
      : `data:${field.mime ?? "image/png"};base64,${field.value}`;
    out.push({ id: `att-${i}`, name: `image-${i + 1}${mimeExt(field.mime)}`, kind: "image", dataUrl, size: dataUrl.length });
  });
  return out;
}

let _activeId: string | null = null;
export function setActiveSession(id: string) { _activeId = id; }
export function getActiveSession() { return _activeId ? getSession(_activeId) : null; }
export function getActiveSessionId() { return _activeId; }
