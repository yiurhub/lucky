import { join } from "path";
import { existsSync } from "fs";
import { readFile, readdir, writeFile, rm, mkdir } from "fs/promises";
import { z } from "zod";
import { getLuckyDir, loadConfig } from "@/config/index.js";
import { getEffectiveModelConfig } from "@/services/providers.js";
import { getAgentState } from "@/agents/index.js";
import { countTokens } from "@/agents/token-utils.js";
import { cachedByMtimes, invalidate } from "@/services/cache.js";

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
const historyFile = (id: string) => join(sessionDir(id), "history.jsonl");

async function ensureDir() { if (!existsSync(SESSIONS_DIR)) await mkdir(SESSIONS_DIR, { recursive: true }); }

export async function createSession(sessionId: string, persona?: string, model?: string): Promise<SessionConfig> {
  // Idempotent: if the session exists, return its config so a re-create
  // doesn't clobber createdAt / wipe history.jsonl.
  const existing = await getSession(sessionId);
  if (existing) {
    invalidateCacheFor(existing.config.id);
    return existing.config;
  }
  await ensureDir();
  const cfg = loadConfig();
  const sid = sessionId || crypto.randomUUID();
  const now = Date.now();
  await mkdir(sessionDir(sid), { recursive: true });
  const config = SessionConfigSchema.parse({
    id: sid,
    persona: persona || "lucky",
    model: model || cfg.defaults.model.primary || "",
    createdAt: now,
    updatedAt: now,
  });
  await writeFile(configFile(sid), JSON.stringify(config, null, 2));
  await writeFile(historyFile(sid), "");
  return config;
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
    // Parallel reads; the caller mtime-caches this so it only fires on miss.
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
  try { await rm(sessionDir(id), { recursive: true, force: true }); invalidateCacheFor(id); return true; } catch { return false; }
}

/** Wipe a session's history without removing the session itself.
 *  Clears both the LangGraph checkpoint and the history.jsonl log;
 *  the session.json (id / persona / model / timestamps) is left
 *  intact so the row re-appears in the SessionsPanel immediately.
 *
 *  Returns false when the session does not exist (caller should
 *  surface as a 404); true on success. */
export async function resetSession(id: string): Promise<boolean> {
  const session = await getSession(id);
  if (!session) return false;
  try {
    const { getCheckpointer } = await import("@/agents/checkpoint.js");
    await getCheckpointer().deleteThread(id);
  } catch { /* agent cold — checkpoint may not exist yet, that's fine */ }
  try { await writeFile(historyFile(id), ""); } catch { /* nothing to clear */ }
  // SQL DELETE inside the checkpointer doesn't bump checkpoints.db mtime
  // reliably, so the mtime-keyed cache won't notice on its own.
  invalidateCacheFor(id);
  return true;
}

function invalidateCacheFor(id: string): void {
  invalidate(`full:${id}`);
  invalidate(`hist:${id}`);
  invalidate(`stats:${id}:h`);
  invalidate(`stats:${id}:n`);
}

export async function appendHistory(sessionId: string, input: string): Promise<void> {
  try {
    const dir = sessionDir(sessionId);
    if (!existsSync(dir)) await mkdir(dir, { recursive: true });
    await writeFile(historyFile(sessionId), JSON.stringify({ input, timestamp: Date.now() }) + "\n", { flag: "a" });
  } catch {}
}

export async function loadHistory(sessionId: string, limit = 50): Promise<string[]> {
  try {
    const f = historyFile(sessionId);
    if (!existsSync(f)) return [];
    const text = (await readFile(f, "utf-8")).trim();
    if (!text) return [];
    const lines = text.split("\n").filter(Boolean);
    return lines.slice(-limit).map((l) => { try { return JSON.parse(l).input; } catch { return ""; } }).filter(Boolean);
  } catch { return []; }
}

/** A single message in a session's full conversation. The renderer
 *  consumes this shape directly for the SessionDetail modal — keep
 *  it stable across releases. */
export interface SessionMessage {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  toolName?: string;
  /** Best-effort token estimate (length / 4). Frontend renders this
   *  as a small badge; the number is for display only. */
  tokenCount: number;
  /** Real token usage from the model's `usage_metadata.total_tokens`
   *  when the provider returned it (assistant messages only). Absent
   *  on messages that carry no usage metadata — callers fall back to
   *  `tokenCount`. Used by the usage aggregation for accurate totals. */
  usageTokens?: number;
  /** Output (completion) tokens from `usage_metadata.output_tokens`.
   *  Absent when the provider didn't report it (older models / some
   *  proxies). Cost formulas use this as a separate input; do NOT
   *  derive it from `usageTokens - input_tokens` because the input
   *  side is also missing on those providers. */
  outputTokens?: number;
  /** Input (prompt) tokens from `usage_metadata.input_tokens` (or
   *  `total_tokens - output_tokens` when input is missing). This is
   *  the real size of the prompt the provider actually saw on that
   *  turn — the one number that matches what would be sent on the
   *  next call (the latest assistant's `inputTokens` IS the current
   *  context size at rest, so `/stats` reports it directly as
   *  `currentTokens` instead of summing per-message estimates).
   *  Absent when the provider reported neither input nor output. */
  inputTokens?: number;
  /** Prompt-cache read tokens from `usage_metadata.input_token_details
   *  .cache_read`. Absent when the provider reports no cache activity. */
  cacheRead?: number;
  /** Prompt-cache write tokens from `usage_metadata.input_token_details
   *  .cache_creation`. Absent when the provider reports no cache activity. */
  cacheWrite?: number;
  /** Unix ms. Best-effort: BaseMessage doesn't always carry a
   *  creation timestamp, so for messages without one we use the
   *  time we read the checkpoint. */
  createdAt: number;
}

/** Per-message token estimate via the BPE encoder shared with the
 *  compaction check. The renderer uses this for the per-message
 *  badge in the timeline; for the "current context size" metric the
 *  backend reads the real provider `input_tokens` off the latest
 *  assistant message. */
function estimateTokens(s: string): number {
  return countTokens(s);
}

/** Read the full conversation (user / assistant / tool / system)
 *  from the persisted checkpoint for the given session. Returns []
 *  if the agent is cold or no checkpoint has been written yet.
 *
 *  Message timestamps come from `additional_kwargs.createdAt` (set
 *  on every HumanMessage at send time). AI / tool messages without
 *  an explicit stamp fall back to the call time of this function,
 *  which is good enough for the SessionDetail modal's chronological
 *  display — the per-day usage dashboard reads its own on-disk log
 *  instead, so it never depends on this fallback.
 *
 *  This is the source of truth for the SessionDetail view — the
 *  history.jsonl log only records user inputs for the TUI.
 *
 *  NOTE: this reads only the LATEST checkpoint. After context
 *  compaction, dropped messages are gone from this view. Callers
 *  that need compaction-immutable totals (per-session usage roll-ups)
 *  must use the full-history walker below, which reads the on-disk
 *  checkpoint store. */
export async function loadFullMessages(sessionId: string): Promise<SessionMessage[]> {
  const dir = join(SESSIONS_DIR, sessionId);
  const files = [join(dir, "checkpoints.db"), join(dir, "checkpoints.db-wal")];
  return cachedByMtimes(`full:${sessionId}`, files, async () => {
    try {
      const state = await getAgentState(sessionId);
      const messages = (state?.values as { messages?: unknown[] } | undefined)?.messages ?? [];
      if (messages.length === 0) return [];
      const fallback = Date.now();
      const toolCallIndex = buildToolCallIndex(messages);
      return messages.map((raw, i) => normalizeMessage(raw, i, fallback, toolCallIndex));
    } catch {
      return [];
    }
  });
}

/** Walk every checkpoint ever written for this session, union their
 *  message arrays, and dedupe by message id, keeping the EARLIEST
 *  `createdAt` per id. Survives context compaction because compaction
 *  only mutates the LATEST checkpoint's message list — older
 *  checkpoints (with their AI messages and `usage_metadata`) stay
 *  on disk. Without this, lifetime counters (per-session tokens,
 *  daily usage) silently drop on every compaction.
 *
 *  Reads directly from `checkpoints.db` rather than going through
 *  LangGraph's `getStateHistory`: SqliteSaver extends MemorySaver and
 *  inherits `list()` from it, which only iterates the in-memory map
 *  populated during this process's lifetime. After a restart the
 *  older checkpoints still live on disk but are invisible to the
 *  saver's history walker, so per-day buckets silently collapse to
 *  the most recent turn. Reading the SQLite table directly bypasses
 *  the in-memory limitation.
 *
 *  mtime-cached so the settings window can poll without re-walking
 *  SQLite; invalidated explicitly on reset. */
export async function loadAllHistoricalMessages(sessionId: string): Promise<SessionMessage[]> {
  const dir = join(SESSIONS_DIR, sessionId);
  const files = [join(dir, "checkpoints.db"), join(dir, "checkpoints.db-wal")];
  return cachedByMtimes(`hist:${sessionId}`, files, () => computeAllHistoricalMessages(sessionId));
}

/** Union every checkpoint's messages, keep earliest `createdAt` per id
 *  (intrinsic — stamped at message creation, stable across checkpoints
 *  and immune to ordering). Reads SQLite directly so older turns
 *  survive the MemorySaver restart gap; falls back to the
 *  LangGraph walker when the SQLite read throws. */
async function computeAllHistoricalMessages(sessionId: string): Promise<SessionMessage[]> {
  // Try the direct SQLite read first; fall back to LangGraph's walker
  // when the per-session DB isn't there yet (cold agent) or the read
  // throws for any reason.
  try {
    const dbPath = join(SESSIONS_DIR, sessionId, "checkpoints.db");
    if (existsSync(dbPath)) {
      const all = await readAllCheckpointMessagesFromSqlite(dbPath);
      if (all.length > 0) return all;
    }
  } catch {}
  try {
    const { getAgentStateHistory } = await import("@/agents/index.js");
    const history = await getAgentStateHistory(sessionId);
    if (history.length === 0) return loadFullMessages(sessionId);
    const all: { msg: SessionMessage; ts: number }[] = [];
    for (const state of history) {
      const messages = (state.values as { messages?: unknown[] } | undefined)?.messages ?? [];
      if (messages.length === 0) continue;
      const toolCallIndex = buildToolCallIndex(messages);
      const fallback = (state as { createdAt?: number }).createdAt ?? Date.now();
      messages.forEach((raw, i) => {
        const msg = normalizeMessage(raw, i, fallback, toolCallIndex);
        all.push({ msg, ts: msg.createdAt });
      });
    }
    all.sort((a, b) => a.ts - b.ts);
    const byId = new Map<string, SessionMessage>();
    for (const { msg } of all) {
      if (!byId.has(msg.id)) byId.set(msg.id, msg);
    }
    return [...byId.values()];
  } catch {
    return loadFullMessages(sessionId);
  }
}

/** Read every checkpoint row from `checkpoints.db` and union their
 *  `channel_values.messages` arrays. Uses better-sqlite3 sync, called
 *  inside the cache loader's microtask — fast for sessions up to a
 *  few thousand checkpoints. Order doesn't matter for the result
 *  because we dedupe by id afterwards. */
async function readAllCheckpointMessagesFromSqlite(dbPath: string): Promise<SessionMessage[]> {
  const mod = await import("better-sqlite3");
  const Database = (mod as unknown as { default?: unknown }).default ?? mod;
  const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
  try {
    const rows = db.prepare(
      `SELECT checkpoint FROM checkpoints ORDER BY created_at ASC`,
    ).all() as Array<{ checkpoint: string }>;
    const all: { msg: SessionMessage; ts: number }[] = [];
    for (const row of rows) {
      let cp: any;
      try { cp = JSON.parse(row.checkpoint); } catch { continue; }
      const messages: unknown[] = cp?.channel_values?.messages ?? [];
      if (messages.length === 0) continue;
      const toolCallIndex = buildToolCallIndex(messages);
      const fallback = Date.now();
      messages.forEach((raw, i) => {
        const msg = normalizeMessage(raw, i, fallback, toolCallIndex);
        all.push({ msg, ts: msg.createdAt });
      });
    }
    all.sort((a, b) => a.ts - b.ts);
    const byId = new Map<string, SessionMessage>();
    for (const { msg } of all) {
      if (!byId.has(msg.id)) byId.set(msg.id, msg);
    }
    return [...byId.values()];
  } finally {
    db.close();
  }
}

/** Aggregate stats for a session. Mirrors what the list and
 *  single-session stats endpoints return.
 *
 *  `historical` picks how far back the cumulative counters reach:
 *    - `false` → latest-checkpoint snapshot only: `byRole` counts,
 *      `currentTokens`, and the model's `contextWindow` / `maxTokens`.
 *      The session LIST uses this so N sessions cost N reads of the
 *      latest checkpoint, not N full-history walks.
 *    - `true`  → additionally sum `tokensByRole` / `cacheRead` /
 *      `cacheWrite` over every checkpoint the session has ever
 *      written (mtime-cached), so lifetime totals survive
 *      compaction. The single-session stats endpoint uses this.
 *
 *  `currentTokens` is the latest assistant's `inputTokens` (the real
 *  prompt size the provider saw — what the next call would send);
 *  when no assistant has run yet it falls back to a BPE estimate of
 *  the loaded messages so the usage ring is non-zero while waiting
 *  for the first LLM call. Returns null when the session dir is gone.
 */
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
}

export async function computeSessionStats(id: string, historical = true): Promise<SessionStats | null> {
  const session = await getSession(id);
  if (!session) return null;
  const dir = sessionDir(id);
  const files = [
    configFile(id),
    join(dir, "checkpoints.db"),
    join(dir, "checkpoints.db-wal"),
  ];
  return cachedByMtimes(`stats:${id}:${historical ? "h" : "n"}`, files, async () => {
    const modelId = session.config.model;
    const cfg = getEffectiveModelConfig(modelId);
    const contextWindow = cfg?.model.contextWindow ?? 0;
    const maxTokens = cfg?.model.maxTokens ?? 0;

    const currentMessages = await loadFullMessages(id);
    const byRole = { user: 0, assistant: 0, tool: 0, system: 0 };
    // Walk newest-first; the latest assistant's `inputTokens` is the
    // current prompt size (older messages are a subset of it).
    let currentTokens = 0;
    for (let i = currentMessages.length - 1; i >= 0; i--) {
      const m = currentMessages[i];
      byRole[m.role] = (byRole[m.role] ?? 0) + 1;
      if (m.role === "assistant" && typeof m.inputTokens === "number") {
        currentTokens = m.inputTokens;
        break;
      }
    }
    if (currentTokens === 0) {
      for (const m of currentMessages) {
        if (typeof m.tokenCount === "number") currentTokens += m.tokenCount;
      }
    }

    let inputTokens = 0;
    let outputTokens = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    if (historical) {
      const historicalMessages = await loadAllHistoricalMessages(id);
      for (const m of historicalMessages) {
        if (m.role !== "assistant") continue;
        if (typeof m.usageTokens === "number") inputTokens += m.usageTokens;
        if (typeof m.outputTokens === "number") outputTokens += m.outputTokens;
        if (typeof m.cacheRead === "number") cacheRead += m.cacheRead;
        if (typeof m.cacheWrite === "number") cacheWrite += m.cacheWrite;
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
    };
  });
}

/** Walk every assistant message and collect each `tool_calls[i].id`
 *  → `tool_calls[i].name` mapping. Tool messages later reference
 *  these ids in their `tool_call_id` field, which is the only
 *  reliable cross-reference after the checkpoint round-trip. */
function buildToolCallIndex(messages: unknown[]): Map<string, string> {
  const idx = new Map<string, string>();
  for (const raw of messages) {
    const m = raw as {
      type?: string;
      tool_calls?: Array<{ id?: string; name?: string }>;
      additional_kwargs?: {
        tool_calls?: Array<{ id?: string; name?: string }>;
      };
    };
    if (normaliseRole(m.type) !== 'assistant') continue;
    const tcs = m.tool_calls ?? m.additional_kwargs?.tool_calls ?? [];
    for (const tc of tcs) {
      if (tc?.id && tc?.name) idx.set(tc.id, tc.name);
    }
  }
  return idx;
}

/** Map a single LangChain BaseMessage to the SessionMessage shape
 *  the renderer expects. Pulled out so the field names live in
 *  one place; the call site stays a one-liner. */
function normalizeMessage(raw: unknown, i: number, fallbackTs: number, toolCallIndex: Map<string, string>): SessionMessage {
  const m = raw as {
    type?: string;
    role?: string;
    content?: unknown;
    name?: string;
    lc_kwargs?: { name?: string; tool_call_id?: string };
    tool_call_id?: string;
    tool_calls?: Array<{ id?: string; name?: string; args?: unknown }>;
    id?: string;
    additional_kwargs?: {
      tool_calls?: Array<{ id?: string; name?: string; args?: unknown }>;
      createdAt?: number;
    };
  };
  const role = normaliseRole(m.type ?? m.role) !== "system"
    ? normaliseRole(m.type ?? m.role)
    : (roleFromClassId(Array.isArray(m.id) ? m.id[m.id.length - 1] : undefined) ?? "system");
  const content = extractContent(m.content);
  const tcId = m.tool_call_id ?? m.lc_kwargs?.tool_call_id;
  const toolName = m.name
    ?? m.lc_kwargs?.name
    ?? m.tool_calls?.[0]?.name
    ?? m.additional_kwargs?.tool_calls?.[0]?.name
    ?? (tcId ? toolCallIndex.get(tcId) : undefined);
  const usage = extractUsage(raw);
  // Prefer the explicit stamp the backend writes at message creation;
  // without it, a checkpoint read can re-interpret old messages as
  // just-landed and the usage panel piles everything into today's bucket.
  // `m` is a plain {lc:1, kwargs:{...}} dict on reload from SQLite, so
  // the stamp lives at `m.kwargs.additional_kwargs.createdAt` — but live
  // BaseMessage instances expose it at `m.additional_kwargs.createdAt`.
  // Read both, prefer the explicit one.
  const ak = m.additional_kwargs ?? (m as { kwargs?: { additional_kwargs?: { createdAt?: number } } }).kwargs?.additional_kwargs ?? {};
  const explicitTs = ak.createdAt;
  const createdAt = typeof explicitTs === "number" && explicitTs > 0
    ? explicitTs
    : (raw as { createdAt?: number })?.createdAt ?? fallbackTs;
  return {
    id: m.id ?? `msg_${i}`,
    role,
    content,
    toolName: role === "tool" ? toolName : undefined,
    tokenCount: estimateTokens(content),
    createdAt,
    ...(usage.usageTokens !== undefined ? { usageTokens: usage.usageTokens } : {}),
    ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage.cacheRead !== undefined ? { cacheRead: usage.cacheRead } : {}),
    ...(usage.cacheWrite !== undefined ? { cacheWrite: usage.cacheWrite } : {}),
  };
}

/** Shape of LangChain's `usage_metadata` on AI responses. Only
 *  assistant messages carry it; user/tool/system messages don't, so
 *  both fields are optional and the function returns `undefined`
 *  (rather than 0) when the metadata is absent — callers distinguish
 *  "no data" from "zero cache". */
interface UsageMeta {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_token_details?: { cache_read?: number; cache_creation?: number };
  output_token_details?: Record<string, number>;
}

/** Pull real token usage + cache-read out of a BaseMessage's
 *  `usage_metadata`. Returns only the fields that are actually
 *  present so the caller can fall back to the length-based estimate
 *  when the provider reported nothing. `inputTokens` is the prompt
 *  size the provider actually saw — the latest assistant's value
 *  is the current context size at rest. */
function extractUsage(raw: unknown): { usageTokens?: number; outputTokens?: number; inputTokens?: number; cacheRead?: number; cacheWrite?: number } {
  // Plain {lc:1, kwargs:{usage_metadata}} dicts (raw SQLite read) keep
  // usage_metadata nested inside `kwargs`; live BaseMessage instances
  // expose it at the top level. Read both.
  const r = raw as { usage_metadata?: UsageMeta; kwargs?: { usage_metadata?: UsageMeta } };
  const um = r.usage_metadata ?? r.kwargs?.usage_metadata;
  if (!um) return {};
  const total = um.total_tokens ?? (um.input_tokens ?? 0) + (um.output_tokens ?? 0);
  const inputTokens = um.input_tokens ?? (typeof um.total_tokens === "number" && typeof um.output_tokens === "number"
    ? um.total_tokens - um.output_tokens
    : undefined);
  return {
    ...(total > 0 ? { usageTokens: total } : {}),
    ...(um.output_tokens !== undefined ? { outputTokens: um.output_tokens } : {}),
    ...(typeof inputTokens === "number" ? { inputTokens } : {}),
    ...(um.input_token_details?.cache_read ? { cacheRead: um.input_token_details.cache_read } : {}),
    ...(um.input_token_details?.cache_creation ? { cacheWrite: um.input_token_details.cache_creation } : {}),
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

/** Resolve role for plain {lc:1, type:"constructor", id:[...]} dicts
 *  read straight from the LangGraph SQLite checkpoint. Live
 *  BaseMessage instances already expose `type === "ai"` etc., but
 *  the raw checkpoint rows we read in `readAllCheckpointMessagesFromSqlite`
 *  carry the class name in `id[m.id.length - 1]`. */
function roleFromClassId(cls: string | undefined): SessionMessage["role"] | undefined {
  switch (cls) {
    case "HumanMessage": return "user";
    case "AIMessage":
    case "AIMessageChunk": return "assistant";
    case "ToolMessage": return "tool";
    case "SystemMessage": return "system";
    default: return undefined;
  }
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

let _activeId: string | null = null;
export function setActiveSession(id: string) { _activeId = id; }
export function getActiveSession() { return _activeId ? getSession(_activeId) : null; }
export function getActiveSessionId() { return _activeId; }
