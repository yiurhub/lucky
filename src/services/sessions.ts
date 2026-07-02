import { join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "fs";
import { readFile, readdir, stat, writeFile, rm, mkdir } from "fs/promises";
import { z } from "zod";
import { getLuckyDir, loadConfig } from "@/config/index.js";
import { getEffectiveModelConfig } from "@/services/providers.js";
import { getAgentState } from "@/agents/index.js";
import { countTokens } from "@/agents/token-utils.js";
import { cachedByMtimes } from "@/services/cache.js";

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
  // Idempotent — callers no longer need to guard with `if (!getSession(id))`.
  // Returning the existing config when the session is already on disk
  // prevents a second call from clobbering `createdAt` and wiping
  // `history.jsonl` (which the second write would do silently). The
  // function's contract is now "ensure this session exists; return its
  // config" — same shape either way.
  const existing = await getSession(sessionId);
  if (existing) return existing.config;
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
    // Parallel reads — each session.json is a small file but the
    // sync version blocks the event loop for N×fs time on every
    // settings-panel refresh. Cached at the caller (sessions:list
    // route) on mtime, so this only fires on cache miss.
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
  return (await getSession(id))?.config || createSession(id);
}

export async function deleteSession(id: string): Promise<boolean> {
  try { await rm(sessionDir(id), { recursive: true, force: true }); return true; } catch { return false; }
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
  return true;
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
      // First pass: build a `tool_call_id → tool_name` index from the
      // assistant messages' `tool_calls` array. LangChain serialises
      // tool invocations on the AIMessage (not on the resulting
      // ToolMessage), so the tool name lives in the AI message that
      // *requested* the call. The ToolMessage only carries the
      // `tool_call_id` (a UUID) — the name was lost when LangGraph's
      // SqliteSaver round-tripped the message, because `name` is
      // stripped from the constructor kwargs at toJSON() time. This
      // backfill is the only way the renderer can show a meaningful
      // tool name on each tool card / TOP TOOLS counter.
      const toolCallIndex = buildToolCallIndex(messages);
      return messages.map((raw, i) => normalizeMessage(raw, i, fallback, toolCallIndex));
    } catch {
      return [];
    }
  });
}

/** Walk every checkpoint ever written for this session, union their
 *  message arrays, and dedupe by message id. Survives context
 *  compaction because compaction only mutates the LATEST checkpoint's
 *  message list — older checkpoints (with their AI messages and
 *  `usage_metadata`) stay on disk.
 *
 *  Without this, any cumulative counter (per-session tokens, daily
 *  usage buckets) silently drops whenever a compaction runs, because
 *  the latest-checkpoint view the renderer used to read has been
 *  shrunk. With this, the same counter is the lifetime total.
 *
 *  The first occurrence of each id wins — that is the checkpoint
 *  where the message was first appended, so `createdAt` (wall
 *  clock at the time of the original call) survives the round-trip
 *  through later compaction. Subsequent checkpoints that also
 *  contain the same id are skipped, so the same LLM call never
 *  counts twice.
 *
 *  Cost: one sequential scan of the persisted checkpoints; cheap
 *  relative to the per-day aggregation this drives. Falls back to
 *  the latest-only view if the agent is cold or the history is
 *  unparseable, so callers can rely on a non-throwing signature.
 *
 *  MEMORY CACHE: the result is held in a per-session mtime-keyed
 *  map so the settings window's frequent polling doesn't re-walk the
 *  full history every tick. The checkpoint store writes to either
 *  the main db file or (under WAL) its `-wal` sidecar on every
 *  step, so the newer of the two file mtimes is the right
 *  invalidation key. When the mtime is unchanged the cached
 *  `SessionMessage[]` is returned directly, no SQLite touched.
 *  Bounded by the number of sessions (one entry each, a few hundred
 *  long session). */
const HISTORICAL_CACHE = new Map<string, { mtimeMs: number; value: SessionMessage[] }>();

async function checkpointMtimeMs(sessionId: string): Promise<number> {
  const dir = join(SESSIONS_DIR, sessionId);
  let mt = 0;
  for (const name of ["checkpoints.db", "checkpoints.db-wal"]) {
    try { mt = Math.max(mt, (await stat(join(dir, name))).mtimeMs); } catch { /* file may not exist yet */ }
  }
  return mt;
}

export async function loadAllHistoricalMessages(sessionId: string): Promise<SessionMessage[]> {
  const mtimeMs = await checkpointMtimeMs(sessionId);
  const cached = HISTORICAL_CACHE.get(sessionId);
  if (cached && cached.mtimeMs === mtimeMs && mtimeMs > 0) return cached.value;
  const result = await computeAllHistoricalMessages(sessionId);
  // Only cache when there is a real checkpoint file to key off —
  // a missing file means we'll fall back to `loadFullMessages` and
  // re-check on the next call anyway, so caching a transient value
  // would just cause a stale "no data" until the file appears.
  if (mtimeMs > 0) HISTORICAL_CACHE.set(sessionId, { mtimeMs, value: result });
  return result;
}

async function computeAllHistoricalMessages(sessionId: string): Promise<SessionMessage[]> {
  try {
    const { getAgentStateHistory } = await import("@/agents/index.js");
    const history = await getAgentStateHistory(sessionId);
    if (history.length === 0) return loadFullMessages(sessionId);
    // Collect every message from every checkpoint together with its
    // OWN `createdAt` (an intrinsic property — `callModel` and
    // `runMessage` stamp it on every AI / human message at creation
    // time, so the value is stable across checkpoints and immune to
    // whether `getStateHistory` returns newest-first or oldest-first).
    // Sort chronologically and dedupe by id keeping the EARLIEST
    // version. The earliest version is the original (pre-compaction)
    // message; a post-compaction `REMOVE_ALL_MSG`-rewritten state
    // can never re-stamp a newer `createdAt` for the same id because
    // the message either still exists (with its original stamp) or
    // doesn't. This is the order-independent replacement for the
    // previous "[...history].reverse() + first wins" hack, which
    // assumed LangGraph returned newest-first and broke when that
    // assumption stopped holding after a compaction.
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
  // Key off session.json + checkpoints.db(+wal) — model binding lives
  // in session.json, the messages in the SQLite file. Cached both at
  // this layer and at the inner loadFullMessages / loadAllHistoricalMessages
  // layers; the outer wrap collapses the per-session N+1 read pattern
  // (list endpoint hits this once per session per render) into one
  // mtime check per request.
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
    // Walk newest-first: tally every role, and stop at the first
    // assistant carrying `inputTokens` — that single value IS the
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
    // Fresh session, no assistant yet: estimate from the loaded
    // messages so the ring has a number before the first real call.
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
  // LangChain's BaseMessage serialises its constructor args in two
  // different places depending on the version / message type:
  //   - Top-level `name` (older / flat)
  //   - Nested `lc_kwargs.name` (0.3+, BaseMessage.toJSON)
  // We look in all three (top-level, lc_kwargs, additional_kwargs)
  // so a ToolMessage's tool name always reaches the renderer.
  //
  // For round-tripped messages, however, `name` is stripped from the
  // constructor kwargs at toJSON() time (LangGraph's SqliteSaver
  // writes only the canonical fields, not the inherited `name`).
  // We backfill the name from the `toolCallIndex` built in
  // `loadFullMessages`: it maps each `tool_call_id` (the only
  // stable cross-reference after the round-trip) back to the tool
  // name declared on the assistant message that requested the call.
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
  const role = normaliseRole(m.type ?? m.role);
  const content = extractContent(m.content);
  const tcId = m.tool_call_id ?? m.lc_kwargs?.tool_call_id;
  const toolName = m.name
    ?? m.lc_kwargs?.name
    ?? m.tool_calls?.[0]?.name
    ?? m.additional_kwargs?.tool_calls?.[0]?.name
    ?? (tcId ? toolCallIndex.get(tcId) : undefined);
  const usage = extractUsage(raw);
  // Prefer the explicit stamp the backend writes at message creation
  // time. Without it, a checkpoint read can re-interpret "old"
  // messages as if they just landed and the usage panel piles
  // everything into today's bucket.
  const explicitTs = m.additional_kwargs?.createdAt;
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
 *  when the provider reported nothing. */
function extractUsage(raw: unknown): { usageTokens?: number; outputTokens?: number; inputTokens?: number; cacheRead?: number; cacheWrite?: number } {
  const um = (raw as { usage_metadata?: UsageMeta })?.usage_metadata;
  if (!um) return {};
  const total = um.total_tokens ?? (um.input_tokens ?? 0) + (um.output_tokens ?? 0);
  // `inputTokens` = the prompt the provider actually saw on this
  // turn. Prefer the explicit `input_tokens` field; fall back to
  // `total - output` when only those are present. This is the
  // single source of truth for "current context size" — the most
  // recent assistant message's `inputTokens` is exactly the
  // number the next LLM call would send, so `/stats` reads it
  // directly instead of summing per-message estimates.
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
