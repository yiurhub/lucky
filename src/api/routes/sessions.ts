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
import {
  listSessions,
  getSession,
  createSession,
  deleteSession,
  resetSession,
  setActiveSession,
  getActiveSessionId,
  loadFullMessages,
} from "@/services/sessions.js";
import { getSessionPersona, getModelConfig } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("sessions-route");

const app = new Hono();

// GET /api/v1/sessions — list every session, with the active one
// flagged and the bound persona resolved.
app.get("/", (c) => {
  const active = getActiveSessionId();
  const sessions = listSessions().map((s) => ({
    ...s,
    boundPersona: getSessionPersona(s.id),
    active: s.id === active,
  }));
  return c.json({ sessions });
});

// GET /api/v1/sessions/:id — single session detail. 404 when the
// session directory doesn't exist (treat as "never created" — the
// renderer can fall back to "create on first use").
app.get("/:id", (c) => {
  const s = getSession(c.req.param("id"));
  if (!s) return c.json({ error: "Session not found" }, 404);
  return c.json({
    ...s.config,
    boundPersona: getSessionPersona(s.config.id),
    active: s.config.id === getActiveSessionId(),
  });
});

// GET /api/v1/sessions/:id/history — full conversation from the
// LangGraph checkpoint (user / assistant / tool / system). Powers
// the SessionDetail modal in the settings window.
app.get("/:id/history", async (c) => {
  const id = c.req.param("id");
  if (!getSession(id)) return c.json({ error: "Session not found" }, 404);
  const limit = Number(c.req.query("limit") ?? 200);
  const messages = await loadFullMessages(id);
  return c.json({ id, count: messages.length, messages: messages.slice(-limit) });
});

// GET /api/v1/sessions/:id/stats — model + per-role message counts
// + token estimates + the live checkpoint token count for the
// context-window usage bar.
app.get("/:id/stats", async (c) => {
  const id = c.req.param("id");
  const session = getSession(id);
  if (!session) return c.json({ error: "Session not found" }, 404);
  const modelId = session.config.model;
  const cfg = getModelConfig(modelId);
  const contextWindow = cfg?.model.contextWindow ?? 0;
  const maxTokens = cfg?.model.maxTokens ?? 0;
  const messages = await loadFullMessages(id);

  const byRole = { user: 0, assistant: 0, tool: 0, system: 0 };
  let inputTokens = 0;
  let outputTokens = 0;
  for (const m of messages) {
    byRole[m.role] = (byRole[m.role] ?? 0) + 1;
    if (m.role === "user") inputTokens += m.tokenCount;
    if (m.role === "assistant") outputTokens += m.tokenCount;
  }

  // Live checkpoint token count — best-effort from the checkpointer
  // when the agent is up. Falls back to the message-list sum when
  // the agent is cold (no checkpoint written yet).
  let currentTokens = inputTokens + outputTokens;
  try {
    const { getCheckpointer } = await import("@/agents/checkpoint.js");
    const cp = getCheckpointer();
    const state = await cp.get({ configurable: { thread_id: id } });
    if (state) currentTokens = Math.max(currentTokens, JSON.stringify(state).length);
  } catch { /* agent cold — use message-list sum */ }

  return c.json({
    id,
    modelId,
    contextWindow,
    maxTokens,
    currentTokens,
    usage: contextWindow > 0 ? currentTokens / contextWindow : 0,
    byRole,
    tokensByRole: { input: inputTokens, output: outputTokens },
  });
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
  const cfg = createSession(parsed.data.id ?? "", parsed.data.persona, parsed.data.model);
  return c.json(cfg, 201);
});

// POST /api/v1/sessions/:id/bind — switch the active session. The
// renderer calls this when the user picks a different session in
// the Personas panel; downstream code (agent runtime, Live2D
// watcher) reacts to the active-session change.
app.post("/:id/bind", (c) => {
  const id = c.req.param("id");
  const s = getSession(id);
  if (!s) return c.json({ error: "Session not found" }, 404);
  setActiveSession(id);
  log.info({ sessionId: id }, "session bound");
  return c.json({ ok: true, activeId: id });
});

// DELETE /api/v1/sessions/:id — remove a session directory.
// Destructive: callers should confirm with the user.
app.delete("/:id", (c) => {
  const id = c.req.param("id");
  if (id === "main") return c.json({ error: "Cannot delete the default session" }, 400);
  const ok = deleteSession(id);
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
