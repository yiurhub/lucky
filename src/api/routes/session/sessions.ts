// Sessions — list / get / create / bind / delete + history + stats.
// Thin HTTP wrapper over @/services/sessions.ts. The live2d settings
// Sessions panel and SessionDetail modal are the primary consumers.

import { Hono } from "hono";
import { z } from "zod";
import { join } from "path";
import {
  listSessions,
  getSession,
  createSession,
  deleteSession,
  resetSession,
  deleteSessionMessage,
  truncateSessionFromMessage,
  replaceSessionMessage,
  setActiveSession,
  getActiveSessionId,
  loadFullMessages,
  loadAllHistoricalMessages,
  loadArchivedMessages,
  loadArchivedMessagePage,
  sliceMessagePage,
  computeSessionStats,
} from "@/services/session/sessions.js";
import type { SessionMessage } from "@/services/session/types.js";
import { getSessionPersona, getLuckyDir } from "@/config/index.js";
import * as persona from "@/services/persona/persona.js";
import { isAcpSession, loadAcpTranscript } from "@/agents/acp/transcript.js";
import { getSystemPromptForSession } from "@/agents/factory/prompt.js";
import { cachedJsonString } from "@/services/bootstrap/cache.js";
import logger from "@/utils/logger.js";

const log = logger("sessions-route");

const SESSIONS_DIR = join(getLuckyDir(), "sessions");

const app = new Hono();

/** CC LogOption.firstPrompt parity (utils/log.ts:246-272): first genuine
 *  user message from the permanent archive, first line truncated to 50 chars
 *  with an ellipsis when longer. Derived on read — never stored, mirroring
 *  CC's resume-picker extracting it from the transcript on the fly. */
function deriveFirstPrompt(messages: { role: string; kind?: string; content: string }[]): string {
  const first = messages.find((m) => m.role === "user" && !m.kind && m.content);
  const text = first?.content ?? "";
  const line = text.split("\n")[0]?.slice(0, 50) ?? "";
  return line + (text.length > 50 ? "…" : "") || "No prompt";
}

// List every session inlined with cumulative stats. `historical: true`
// so tokensByRole/cacheRead/cacheWrite reflect every billed turn —
// after compaction, the latest checkpoint's usage drops to only
// post-compaction turns, so `false` would zero the usage rings.
// mtime-cached on every session.json + checkpoints.db so firstPrompt /
// stats (message-derived) stay fresh as turns land; renderer polls.
app.get("/", async (c) => {
  const active = getActiveSessionId();
  const sessions = await listSessions();
  const files = [
    SESSIONS_DIR,
    ...sessions.flatMap((s) => [
      join(SESSIONS_DIR, s.id, "session.json"),
      join(SESSIONS_DIR, s.id, "checkpoints.db"),
    ]),
  ];
  const body = await cachedJsonString(`sessions:list:${active ?? ""}`, files, async () => {
    const [statsResults, promptResults] = await Promise.all([
      Promise.allSettled(sessions.map((s) => computeSessionStats(s.id, true))),
      Promise.allSettled(sessions.map((s) => loadArchivedMessages(s.id))),
    ]);
    const data = sessions.map((s, i) => {
      const firstPrompt = promptResults[i].status === "fulfilled"
        ? deriveFirstPrompt(promptResults[i].value)
        : "No prompt";
      return {
        ...s,
        boundPersona: getSessionPersona(s.id),
        active: s.id === active,
        stats: statsResults[i].status === "fulfilled" ? statsResults[i].value : null,
        firstPrompt,
        // CC `customTitle || firstPrompt` parity: no title is ever stored on
        // the session (the schema has no such field), so the display title is
        // always the derived firstPrompt. Kept as a distinct field so a future
        // title source (rename / agent summary) slots in without a wire change.
        title: firstPrompt,
      };
    });
    // Hermes api_server.py:3278 pagination shape parity: {object:"list",
    // data, limit, offset, has_more}. `sessions` kept as a legacy key for
    // backward compat with frontend consumers that read `.sessions`.
    return { object: "list" as const, data, sessions: data, limit: data.length, offset: 0, has_more: false };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

// Single session detail. 404 when the session directory doesn't exist.
app.get("/:id", async (c) => {
  const s = await getSession(c.req.param("id"));
  if (!s) return c.json({ error: "Session not found" }, 404);
  return c.json({
    ...s.config,
    boundPersona: getSessionPersona(s.config.id),
    active: s.config.id === getActiveSessionId(),
  });
});

// Full conversation from the LangGraph checkpoint. `totalTokens` is the
// cumulative sum over every assistant turn (not bounded by `limit`, not
// pruned by compaction) — must match `/stats`.tokensByRole.input so the
// detail view agrees with the list ring.
app.get("/:id/history", async (c) => {
  const id = c.req.param("id");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  // ACP/CLI-proxy session — history comes from the ACP transcript (no LangGraph
  // checkpoint). Same wire shape, so the panel renders reloaded ACP chats.
  if (isAcpSession(id)) {
    const rows = await loadAcpTranscript(id);
    let totalTokens = 0;
    for (const m of rows) if (m.role === "assistant" && typeof m.usageTokens === "number") totalTokens += m.usageTokens;
    const last = [...rows].reverse().find((m) => m.role === "assistant");
    const currentTokens = last?.inputTokens ?? 0;
    return c.json({ id, count: rows.length, totalTokens, currentTokens, systemPrompt: "", messages: rows });
  }
  // `limit` omitted → return the full list; the checkpoint is the natural bound.
  const limitParam = c.req.query("limit");
  const limit = limitParam !== undefined ? Number(limitParam) : undefined;
  // `complete` = full archived transcript (survives compaction/prune) for the
  // detail view. `current` = live checkpoint window, used only to derive the
  // real prompt size. `allMessages` = usage-bearing rows for cumulative totals.
  const [complete, current, allMessages] = await Promise.all([
    loadArchivedMessages(id, { inflate: true }),
    loadFullMessages(id),
    loadAllHistoricalMessages(id),
  ]);
  let totalTokens = 0;
  for (const m of allMessages) {
    if (m.role === "assistant" && typeof m.usageTokens === "number") totalTokens += m.usageTokens;
  }
  // `currentTokens` mirrors `/stats`: most recent assistant's `inputTokens`,
  // skipping streaming chunks (input_tokens === 0). Falls back to BPE sum.
  let currentTokens = 0;
  for (let i = current.length - 1; i >= 0; i--) {
    const m = current[i];
    if (m.role === "assistant" && typeof m.inputTokens === "number" && m.inputTokens > 0) {
      currentTokens = m.inputTokens;
      break;
    }
  }
  if (currentTokens === 0) {
    for (const m of current) {
      if (typeof m.tokenCount === "number") currentTokens += m.tokenCount;
    }
  }
  // CC parity: system prompt is NOT shown in the message list (CC normalizes
  // it away in normalizeMessagesForAPI). It's only visible via /context.
  // Slice the archive to the segment AFTER the most recent compaction_summary
  // so the chat surface shows only post-compact content.
  let afterCompaction = complete;
  for (let i = complete.length - 1; i >= 0; i--) {
    if ((complete[i] as any).kind === "compaction_summary" || (complete[i] as any).id === "__compaction_summary__") {
      afterCompaction = complete.slice(i);
      break;
    }
  }
  const transcript = afterCompaction.filter((m) => m.role !== "system");
  const limited = limit !== undefined ? transcript.slice(-limit) : transcript;
  const messages = limited;
  // Assembled system prompt for the detail view's "system" tab — the
  // verbatim string the model received on the last turn (read from the
  // persisted prompt file; assembled once for a cold session). Carried as
  // a sibling field, NOT injected into `messages`: the transcript array
  // also feeds the main chat surface (app.tsx maps every row to a chat
  // bubble), so embedding the prompt there would dump it into chat.
  let systemPrompt = "";
  try { systemPrompt = await getSystemPromptForSession(id, getSessionPersona(id) || "lucky"); } catch {}
  return c.json({ id, count: messages.length, totalTokens, currentTokens, systemPrompt, messages });
});

// Cursor-paged transcript window (AionUi `MessageCursorPage` parity) — the
// SessionDetail modal + aionui conversation page page backward through a
// 1000+ message history instead of mounting it all at once. `/history` stays
// for the chat surfaces that read the full list.
app.get("/:id/messages", async (c) => {
  const id = c.req.param("id");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  const limitParam = Number(c.req.query("limit") ?? 50);
  const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, Math.trunc(limitParam))) : 50;
  const before = c.req.query("before") || undefined;
  const anchor = c.req.query("anchor_message_id") || undefined;
  const compact = c.req.query("content_mode") === "compact";
  let page: { items: SessionMessage[]; oldestCursor: string | null; newestCursor: string | null; hasMoreBefore: boolean; hasMoreAfter: boolean };
  if (isAcpSession(id)) {
    // ACP/CLI-proxy session — page the transcript rows in memory (same wire shape).
    const rows = await loadAcpTranscript(id);
    const sliced = sliceMessagePage(rows, limit, before, anchor);
    page = {
      items: sliced.page,
      oldestCursor: sliced.page[0]?.id ?? null,
      newestCursor: sliced.page[sliced.page.length - 1]?.id ?? null,
      hasMoreBefore: sliced.hasBefore,
      hasMoreAfter: sliced.hasAfter,
    };
  } else {
    page = await loadArchivedMessagePage(id, { limit, before, anchorMessageId: anchor, compact });
  }
  // Assembled system prompt for the detail view's "system" tab (same as /history).
  let systemPrompt = "";
  try { systemPrompt = await getSystemPromptForSession(id, getSessionPersona(id) || "lucky"); } catch {}
  // AionUi `MessageCursorPage` wire shape — the service speaks camelCase, the
  // wire speaks snake_case; mapping here keeps both sides aligned.
  return c.json({
    items: page.items,
    oldest_cursor: page.oldestCursor,
    newest_cursor: page.newestCursor,
    has_more_before: page.hasMoreBefore,
    has_more_after: page.hasMoreAfter,
    system_prompt: systemPrompt,
  });
});

// Single-session breakdown: model + per-role counts + real token totals
// from the checkpoint. `historical: true` sums across every checkpoint
// so totals survive compaction. Shares `computeSessionStats` with list.
// mtime-cached like the list endpoint — the detail modal + agents header
// read this on every open, and computing it over a 1000+ message session is
// the slowest leg of the detail load.
app.get("/:id/stats", async (c) => {
  const id = c.req.param("id");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  const body = await cachedJsonString(`sessions:stats:${id}`, [
    join(SESSIONS_DIR, id, "session.json"),
    join(SESSIONS_DIR, id, "checkpoints.db"),
  ], async () => {
    // cachedJsonString already JSON.stringify's the loader's return value;
    // returning a pre-stringified string here double-encodes it (res.json()
    // then yields a string, not the stats object), which made the frontend's
    // token ring read `stats.currentTokens` off a string and crash.
    return await computeSessionStats(id, true);
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

// Single-session usage endpoint returning cost, tokens, context window fill %, and model.
// Historical totals survive compaction. Cached per-session.
app.get("/:id/usage", async (c) => {
  const id = c.req.param("id");
  const stats = await computeSessionStats(id, true);
  if (!stats) return c.json({ error: "Session not found" }, 404);
  return c.json({
    cost: stats.cost ?? 0,
    tokens: {
      input: stats.tokensByRole.input,
      output: stats.tokensByRole.output,
      cacheRead: stats.cacheRead,
      cacheWrite: stats.cacheWrite,
    },
    contextWindowFillPct: stats.usage,
    model: stats.modelId,
  });
});

// Create a new session. Empty body → uuid-keyed session with defaults.
const CreateSchema = z.object({
  id: z.string().optional(),
  persona: z.string().optional(),
  model: z.string().optional(),
  // Session working directory (Hermes `session.create` cwd parity). The
  // frontend pins the project dir so every turn + scheduled run anchors to it.
  cwd: z.string().optional(),
});
app.post("/", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = CreateSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const cfg = await createSession(parsed.data.id ?? "", parsed.data.persona, parsed.data.model, parsed.data.cwd);
  return c.json(cfg, 201);
});

// Switch the active session. Downstream (agent runtime, Live2D watcher)
// reacts to the active-session change.
app.post("/:id/bind", async (c) => {
  const id = c.req.param("id");
  const s = await getSession(id);
  if (!s) return c.json({ error: "Session not found" }, 404);
  setActiveSession(id);
  log.info({ sessionId: id }, "session bound");
  return c.json({ ok: true, activeId: id });
});

/** Read the persona currently bound to a session. Mirrors the live2d
 *  settings panel's `personas:current` IPC, so the renderer can drop
 *  its main-process disk reader and go through one HTTP path. Returns
 *  the full Persona record (not just the id) so the renderer gets the
 *  live2d_config + display name in one round-trip — the IPC handler on
 *  the live2d side used to resolve the id a second time and raced with
 *  persona mutations. */
app.get("/:id/persona", async (c) => {
  const id = c.req.param("id");
  const p = await persona.getSessionPersona(id);
  return c.json({ sessionId: id, persona: p });
});

/** Rebind the persona on a session WITHOUT changing the active session.
 *  Chat input keeps talking to the same sessionId; only the persona flips. */
const BindPersonaSchema = z.object({ persona: z.string().min(1) });
app.post("/:id/persona", async (c) => {
  const id = c.req.param("id");
  const session = await getSession(id);
  if (!session) return c.json({ error: "Session not found" }, 404);
  const parsed = BindPersonaSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  // Persist via setSessionPersona so BOTH session.json and config.json update;
  // getSessionPersona reads session.json, so an in-memory-only write would no-op after restart.
  const ok = await persona.setSessionPersona(id, parsed.data.persona);
  if (!ok) return c.json({ error: `Persona "${parsed.data.persona}" not found` }, 404);
  log.info({ sessionId: id, persona: parsed.data.persona }, "session persona bound");
  return c.json({ ok: true, sessionId: id, persona: parsed.data.persona });
});

// Remove a session directory. Destructive — callers must confirm.
app.delete("/:id", async (c) => {
  const id = c.req.param("id");
  if (id === "main") return c.json({ error: "Cannot delete the default session" }, 400);
  const ok = await deleteSession(id);
  if (!ok) return c.json({ error: "Session not found" }, 404);
  return c.json({ ok: true });
});

// Set the per-session model. Takes effect on the next invoke (the in-flight
// LLM call, if any, finishes with the old model). Empty modelId clears the
// override so the session falls back to config.defaults.model.primary.
const SetModelSchema = z.object({ modelId: z.string() });
app.put("/:id/model", async (c) => {
  const id = c.req.param("id");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  const parsed = SetModelSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const { setSessionModel } = await import("@/services/session/config.js");
  const ok = await setSessionModel(id, parsed.data.modelId);
  if (!ok) return c.json({ error: "Failed to set model" }, 500);
  log.info({ sessionId: id, modelId: parsed.data.modelId }, "session model set");
  return c.json({ ok: true, sessionId: id, modelId: parsed.data.modelId });
});

// Set the per-session reasoning effort. Takes effect on the next invoke (the
// in-flight LLM call, if any, finishes with the old effort). "auto" clears the
// override so the default (max) applies.
const SetEffortSchema = z.object({ effort: z.enum(["low", "medium", "high", "max", "auto"]) });
app.put("/:id/effort", async (c) => {
  const id = c.req.param("id");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  const parsed = SetEffortSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const { setSessionEffort } = await import("@/services/session/config.js");
  const ok = await setSessionEffort(id, parsed.data.effort);
  if (!ok) return c.json({ error: "Failed to set effort" }, 500);
  log.info({ sessionId: id, effort: parsed.data.effort }, "session effort set");
  return c.json({ ok: true, sessionId: id, effort: parsed.data.effort });
});

// Wipe the session's history (checkpoint + history.jsonl) but keep the
// session row (id / persona / model / timestamps). Fresh thread, same persona.
app.post("/:id/reset", async (c) => {
  const id = c.req.param("id");
  const ok = await resetSession(id);
  if (!ok) return c.json({ error: "Session not found" }, 404);
  log.info({ sessionId: id }, "session reset");
  return c.json({ ok: true });
});

// Permanently remove one message from the session — live checkpoint context
// (RemoveMessage via the addMessages reducer) plus the permanent `messages`
// archive + FTS sidecars, so the next /history load and a later turn both drop
// it. The frontend's message id is the archive's message_id (LangChain id).
app.delete("/:id/messages/:msgId", async (c) => {
  const id = c.req.param("id");
  const msgId = c.req.param("msgId");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  await deleteSessionMessage(id, msgId);
  return c.json({ ok: true });
});

// Truncate the session at a message (inclusive) - drops that message and
// everything after it from checkpoint + archive + FTS. Regenerate / edit-resend
// call this against the user message, then re-send the (edited) text as a
// fresh turn so the backend never accumulates a duplicate user message or a
// stale assistant reply.
const TruncateSchema = z.object({ fromMessageId: z.string() });
app.post("/:id/truncate", async (c) => {
  const id = c.req.param("id");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  const parsed = TruncateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const ok = await truncateSessionFromMessage(id, parsed.data.fromMessageId);
  return c.json({ ok });
});

// Replace one message's content in place (no rerun) - the edit "Save" path.
// Following messages are NOT truncated; the text is overwritten in checkpoint +
// archive + FTS so /history reflects the edit on reload.
const ReplaceMessageSchema = z.object({ content: z.string() });
app.put("/:id/messages/:msgId", async (c) => {
  const id = c.req.param("id");
  const msgId = c.req.param("msgId");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  const parsed = ReplaceMessageSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const ok = await replaceSessionMessage(id, msgId, { content: parsed.data.content });
  return c.json({ ok });
});

// Per-message file snapshots (CC file-history parity) — which files changed
// per user message, so the UI can offer "rewind to this message". Cached on the
// snapshots.json mtime; the actual diff stats are re-derived per miss.
app.get("/:id/file-history", async (c) => {
  const id = c.req.param("id");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  const snapsFile = join(getLuckyDir(), "file-history", id, "snapshots.json");
  const body = await cachedJsonString(`file-history:${id}`, [snapsFile], async () => {
    const { list } = await import("@/services/filesystem/filesystem.js");
    const snaps = await list(id);
    return {
      snapshots: snaps.map((s) => ({
        messageId: s.messageId,
        timestamp: s.timestamp,
        filesChanged: s.filesChanged,
        insertions: s.insertions,
        deletions: s.deletions,
      })),
    };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

// Rewind tracked files to a message's snapshot. Restores each file to the
// version recorded at that message (deleting files that didn't exist then).
const RewindSchema = z.object({ messageId: z.string().min(1) });
app.post("/:id/file-history/rewind", async (c) => {
  const id = c.req.param("id");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  const parsed = RewindSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const { rewind } = await import("@/services/filesystem/filesystem.js");
  const res = await rewind(id, parsed.data.messageId);
  if (!res.found) return c.json({ error: "Snapshot not found" }, 404);
  return c.json({ changed: res.changed });
});

export default app;
