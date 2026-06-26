import { join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "fs";
import { z } from "zod";
import { getLuckyDir, loadConfig } from "@/config/index.js";
import { getAgentState } from "@/agents/index.js";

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

function ensureDir() { if (!existsSync(SESSIONS_DIR)) mkdirSync(SESSIONS_DIR, { recursive: true }); }

export function createSession(sessionId: string, persona?: string, model?: string): SessionConfig {
  // Idempotent — callers no longer need to guard with `if (!getSession(id))`.
  // Returning the existing config when the session is already on disk
  // prevents a second call from clobbering `createdAt` and wiping
  // `history.jsonl` (which the second `writeFileSync(..., "")` would
  // do silently). The function's contract is now "ensure this session
  // exists; return its config" — same shape either way.
  const existing = getSession(sessionId);
  if (existing) return existing.config;
  ensureDir();
  const cfg = loadConfig();
  const sid = sessionId || crypto.randomUUID();
  const now = Date.now();
  mkdirSync(sessionDir(sid), { recursive: true });
  const config = SessionConfigSchema.parse({
    id: sid,
    persona: persona || "lucky",
    model: model || cfg.defaults.model.primary || "",
    createdAt: now,
    updatedAt: now,
  });
  writeFileSync(configFile(sid), JSON.stringify(config, null, 2));
  writeFileSync(historyFile(sid), "");
  return config;
}

export function getSession(id: string): { config: SessionConfig } | null {
  ensureDir();
  try {
    const cf = configFile(id);
    if (!existsSync(cf)) return null;
    return { config: SessionConfigSchema.parse(JSON.parse(readFileSync(cf, "utf-8"))) };
  } catch { return null; }
}

export function listSessions(): SessionConfig[] {
  ensureDir();
  try {
    return readdirSync(SESSIONS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => { try { return SessionConfigSchema.parse(JSON.parse(readFileSync(configFile(d.name), "utf-8"))); } catch { return null; } })
      .filter(Boolean) as SessionConfig[];
  } catch { return []; }
}

export function getOrCreateSession(id: string): SessionConfig {
  return getSession(id)?.config || createSession(id);
}

export function deleteSession(id: string): boolean {
  const dir = sessionDir(id);
  if (!existsSync(dir)) return false;
  try { rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; }
}

/** Wipe a session's history without removing the session itself.
 *  Clears both the LangGraph checkpoint and the history.jsonl log;
 *  the session.json (id / persona / model / timestamps) is left
 *  intact so the row re-appears in the SessionsPanel immediately.
 *
 *  Returns false when the session does not exist (caller should
 *  surface as a 404); true on success. */
export async function resetSession(id: string): Promise<boolean> {
  const session = getSession(id);
  if (!session) return false;
  try {
    const { getCheckpointer } = await import("@/agents/checkpoint.js");
    await getCheckpointer().deleteThread(id);
  } catch { /* agent cold — checkpoint may not exist yet, that's fine */ }
  try { writeFileSync(historyFile(id), ""); } catch { /* nothing to clear */ }
  return true;
}

export function appendHistory(sessionId: string, input: string): void {
  try {
    const dir = sessionDir(sessionId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(historyFile(sessionId), JSON.stringify({ input, timestamp: Date.now() }) + "\n", { flag: "a" });
  } catch {}
}

export function loadHistory(sessionId: string, limit = 50): string[] {
  try {
    const f = historyFile(sessionId);
    if (!existsSync(f)) return [];
    const lines = readFileSync(f, "utf-8").trim().split("\n").filter(Boolean);
    return lines.slice(-limit).map(l => { try { return JSON.parse(l).input; } catch { return ""; } }).filter(Boolean);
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
  /** Prompt-cache read tokens from `usage_metadata.input_token_details
   *  .cache_read`. Absent when the provider reports no cache activity. */
  cacheRead?: number;
  /** Unix ms. Best-effort: BaseMessage doesn't always carry a
   *  creation timestamp, so for messages without one we use the
   *  time we read the checkpoint. */
  createdAt: number;
}

/** Rough token estimate. OpenAI's "1 token ≈ 4 chars" rule is
 *  good enough for display — the renderer doesn't use this for
 *  billing or anything requiring exactness. */
function estimateTokens(s: string): number {
  return Math.max(1, Math.ceil(s.length / 4));
}

/** Read the full conversation (user / assistant / tool / system)
 *  from the LangGraph checkpoint for the given session. Returns []
 *  if the agent is cold or no checkpoint has been written yet.
 *
 *  This is the source of truth for the SessionDetail view — the
 *  history.jsonl log only records user inputs for the TUI. */
export async function loadFullMessages(sessionId: string): Promise<SessionMessage[]> {
  try {
    const state = await getAgentState(sessionId);
    const messages = (state?.values as { messages?: unknown[] } | undefined)?.messages ?? [];
    const now = Date.now();
    return messages.map((raw, i) => normalizeMessage(raw, i, now));
  } catch {
    return [];
  }
}

/** Map a single LangChain BaseMessage to the SessionMessage shape
 *  the renderer expects. Pulled out so the field names live in
 *  one place; the call site stays a one-liner. */
function normalizeMessage(raw: unknown, i: number, fallbackTs: number): SessionMessage {
  const m = raw as {
    type?: string;
    role?: string;
    content?: unknown;
    name?: string;
    tool_call_id?: string;
    tool_calls?: Array<{ name?: string; args?: unknown }>;
    id?: string;
    additional_kwargs?: { tool_calls?: Array<{ name?: string; args?: unknown }> };
  };
  const role = normaliseRole(m.type ?? m.role);
  const content = extractContent(m.content);
  const toolName = m.name
    ?? m.tool_calls?.[0]?.name
    ?? m.additional_kwargs?.tool_calls?.[0]?.name;
  const usage = extractUsage(raw);
  return {
    id: m.id ?? `msg_${i}`,
    role,
    content,
    toolName: role === "tool" ? toolName : undefined,
    tokenCount: estimateTokens(content),
    createdAt: (raw as { createdAt?: number })?.createdAt ?? fallbackTs,
    ...(usage.usageTokens !== undefined ? { usageTokens: usage.usageTokens } : {}),
    ...(usage.cacheRead !== undefined ? { cacheRead: usage.cacheRead } : {}),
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
function extractUsage(raw: unknown): { usageTokens?: number; cacheRead?: number } {
  const um = (raw as { usage_metadata?: UsageMeta })?.usage_metadata;
  if (!um) return {};
  const total = um.total_tokens ?? (um.input_tokens ?? 0) + (um.output_tokens ?? 0);
  return {
    ...(total > 0 ? { usageTokens: total } : {}),
    ...(um.input_token_details?.cache_read ? { cacheRead: um.input_token_details.cache_read } : {}),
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
