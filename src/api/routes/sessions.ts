// Sessions — list / get / create / bind / delete + history + stats.
//
// The live2d settings window's "Sessions" panel reads this
// endpoint to populate its list. The bind call writes the active
// sessionId into the persona binding — equivalent to calling
// `persona-switch` for the persona on the other end.
//
// Storage: each session is a directory under ~/.lucky/sessions/{id}/
// with session.json (config) + checkpoints.db (LangGraph state, the
// source of truth for full conversation context). The TUI-only
// history.jsonl log is separate and not exposed through the
// sessions:history IPC — the live2d SessionDetail modal reads
// full messages from the checkpoint via `loadFullMessages` below.
//
// The full session service lives in @/services/sessions.ts; this
// route is a thin HTTP wrapper.

import { Hono } from "hono";
import { z } from "zod";
import { join } from "path";
import {
  listSessions,
  getSession,
  createSession,
  deleteSession,
  resetSession,
  setActiveSession,
  getActiveSessionId,
  loadFullMessages,
  loadAllHistoricalMessages,
  computeSessionStats,
} from "@/services/sessions.js";
import { getSessionPersona, loadConfig, writeConfig, reloadConfig, getLuckyDir } from "@/config/index.js";
import { getPersona } from "@/services/persona.js";
import { cachedJsonString } from "@/services/cache.js";
import logger from "@/utils/logger.js";

const log = logger("sessions-route");

const SESSIONS_DIR = join(getLuckyDir(), "sessions");

const app = new Hono();

// GET /api/v1/sessions — list every session, each inlined with a
// lightweight stats snapshot (`historical: false` → latest checkpoint
// only, no per-session history walk). One request returns the whole
// list plus the per-session role bars / usage rings, replacing the
// renderer's old 1 + N pattern (one list call, then one stats call
// per session). The detail modal reads its heavier breakdown from
// /:id/history, so it never needed per-session /stats anyway.
app.get("/", async (c) => {
  // Cached on the sessions dir + every session.json + the active
  // session id. listSessions does N parallel readFile (no longer
  // sync-blocking) and computeSessionStats is mtime-cached at
  // the service layer; wrapping the whole response collapses the
  // per-render N+1 read pattern into one mtime check on cache hit.
  const active = getActiveSessionId();
  const sessions = await listSessions();
  const files = [SESSIONS_DIR, ...sessions.map((s) => join(SESSIONS_DIR, s.id, "session.json"))];
  // Pre-serialised — the renderer polls this on every settings paint.
  const body = await cachedJsonString(`sessions:list:${active ?? ""}`, files, async () => {
    // `allSettled`, not `all` — a single corrupt / not-yet-initialised
    // checkpoint mustn't blank the entire list for the other sessions.
    // The renderer reads `stats` as nullable per row and renders an
    // empty ring / bar when it's missing.
    const results = await Promise.allSettled(sessions.map((s) => computeSessionStats(s.id, false)));
    return {
      sessions: sessions.map((s, i) => ({
        ...s,
        boundPersona: getSessionPersona(s.id),
        active: s.id === active,
        stats: results[i].status === "fulfilled" ? results[i].value : null,
      })),
    };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

// GET /api/v1/sessions/:id — single session detail. 404 when the
// session directory doesn't exist (treat as "never created" — the
// renderer can fall back to "create on first use").
app.get("/:id", async (c) => {
  const s = await getSession(c.req.param("id"));
  if (!s) return c.json({ error: "Session not found" }, 404);
  return c.json({
    ...s.config,
    boundPersona: getSessionPersona(s.config.id),
    active: s.config.id === getActiveSessionId(),
  });
});

// GET /api/v1/sessions/:id/history — full conversation from the
// LangGraph checkpoint (user / assistant / tool / system). Powers
// the SessionDetail modal in the settings window. `totalTokens` is
// the cumulative sum of provider-reported `usageTokens` over every
// assistant message the session has ever produced (NOT bounded by
// `limit`, and NOT pruned by compaction — uses the full checkpoint
// history) — the same metric `/stats` reports as `tokensByRole.input`
// and the number the session-list ring shows. Without this, the
// detail view would re-derive a different number from the sliced
// window and disagree with the list.
app.get("/:id/history", async (c) => {
  const id = c.req.param("id");
  if (!await getSession(id)) return c.json({ error: "Session not found" }, 404);
  // `limit` is optional. When absent we return the full message
  // list — the detail view wants to see every message, not the
  // last 200. The renderer's history is bounded only by the
  // LangGraph checkpoint for that session, which is the natural
  // upper bound.
  const limitParam = c.req.query("limit");
  const limit = limitParam !== undefined ? Number(limitParam) : undefined;
  const [messages, allMessages] = await Promise.all([
    loadFullMessages(id),
    loadAllHistoricalMessages(id),
  ]);
  let totalTokens = 0;
  for (const m of allMessages) {
    if (m.role === "assistant" && typeof m.usageTokens === "number") totalTokens += m.usageTokens;
  }
  // `currentTokens` mirrors the metric `/stats` returns (the most
  // recent assistant's `inputTokens` — the real prompt size the
  // provider saw on the last call, which IS what the next call
  // would send). Falls back to a BPE sum of the loaded messages
  // for sessions with no assistant yet (fresh user input waiting
  // for the first LLM call).
  let currentTokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && typeof m.inputTokens === "number") {
      currentTokens = m.inputTokens;
      break;
    }
  }
  if (currentTokens === 0) {
    for (const m of messages) {
      if (typeof m.tokenCount === "number") currentTokens += m.tokenCount;
    }
  }
  const out = limit !== undefined ? messages.slice(-limit) : messages;
  return c.json({ id, count: out.length, totalTokens, currentTokens, messages: out });
});

// GET /api/v1/sessions/:id/stats — full single-session breakdown:
// model + per-role counts + real token totals from the LangGraph
// checkpoint + the live context-window usage. `historical: true`
// sums the cumulative counters over every checkpoint so they survive
// compaction. Logic lives in `computeSessionStats` so the list
// endpoint and this route share one implementation.
app.get("/:id/stats", async (c) => {
  const id = c.req.param("id");
  const stats = await computeSessionStats(id, true);
  if (!stats) return c.json({ error: "Session not found" }, 404);
  return c.json(stats);
});

// POST /api/v1/sessions — create a new session. Body is optional;
// an empty body produces a uuid-keyed session with default
// persona + model. Returns the new config.
const CreateSchema = z.object({
  id: z.string().optional(),
  persona: z.string().optional(),
  model: z.string().optional(),
});
app.post("/", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = CreateSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const cfg = await createSession(parsed.data.id ?? "", parsed.data.persona, parsed.data.model);
  return c.json(cfg, 201);
});

// POST /api/v1/sessions/:id/bind — switch the active session. The
// renderer calls this when the user picks a different session in
// the Personas panel; downstream code (agent runtime, Live2D
// watcher) reacts to the active-session change.
app.post("/:id/bind", async (c) => {
  const id = c.req.param("id");
  const s = await getSession(id);
  if (!s) return c.json({ error: "Session not found" }, 404);
  setActiveSession(id);
  log.info({ sessionId: id }, "session bound");
  return c.json({ ok: true, activeId: id });
});

/** POST /api/v1/sessions/:id/persona — rebind the persona on a single
 *  session WITHOUT changing the active session. This is the flyout
 *  path: the user picks a character and the renderer updates the
 *  session's persona binding; the chat input keeps talking to the
 *  same `sessionId`. */
const BindPersonaSchema = z.object({ persona: z.string().min(1) });
app.post("/:id/persona", async (c) => {
  const id = c.req.param("id");
  const session = await getSession(id);
  if (!session) return c.json({ error: "Session not found" }, 404);
  const parsed = BindPersonaSchema.safeParse(c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  if (!getPersona(parsed.data.persona)) return c.json({ error: `Persona "${parsed.data.persona}" not found` }, 404);
  // Update both the session row AND the top-level personas binding so
  // getSessionPersona() picks it up next call.
  session.config.persona = parsed.data.persona;
  const cfg = loadConfig();
  const list = cfg.personas?.filter((p) => p.sessionId !== id) ?? [];
  list.push({ sessionId: id, name: parsed.data.persona });
  cfg.personas = list;
  writeConfig(cfg);
  reloadConfig();
  log.info({ sessionId: id, persona: parsed.data.persona }, "session persona bound");
  return c.json({ ok: true, sessionId: id, persona: parsed.data.persona });
});

// DELETE /api/v1/sessions/:id — remove a session directory.
// Destructive: callers should confirm with the user.
app.delete("/:id", async (c) => {
  const id = c.req.param("id");
  if (id === "main") return c.json({ error: "Cannot delete the default session" }, 400);
  const ok = await deleteSession(id);
  if (!ok) return c.json({ error: "Session not found" }, 404);
  return c.json({ ok: true });
});

// POST /api/v1/sessions/:id/reset — wipe the session's history
// (LangGraph checkpoint + history.jsonl) but keep the session row
// (id / persona / model / timestamps). The user starts a fresh
// conversation thread against the same persona.
app.post("/:id/reset", async (c) => {
  const id = c.req.param("id");
  const ok = await resetSession(id);
  if (!ok) return c.json({ error: "Session not found" }, 404);
  log.info({ sessionId: id }, "session reset");
  return c.json({ ok: true });
});

export default app;
