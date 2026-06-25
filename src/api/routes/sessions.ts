// Sessions — list / get / create / bind / delete.
//
// The live2d settings window's "Sessions" panel reads this
// endpoint to populate its list. The bind call writes the active
// sessionId into the persona binding — equivalent to calling
// `persona-switch` for the persona on the other end.
//
// Storage: each session is a directory under ~/.lucky/sessions/{id}/
// with a session.json (config) and history.jsonl (append-only log).
// The full session service lives in @/services/session.ts; this
// route is a thin HTTP wrapper.

import { Hono } from "hono";
import { z } from "zod";
import {
  listSessions,
  getSession,
  createSession,
  deleteSession,
  loadHistory,
  setActiveSession,
  getActiveSessionId,
} from "@/services/session.js";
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

// GET /api/v1/sessions/:id/history — last N conversation inputs
// (the renderer treats the live chat as a stream and rebuilds
// the full transcript from the chat store; this endpoint is the
// "view history" surface for the session detail modal).
app.get("/:id/history", (c) => {
  const id = c.req.param("id");
  if (!getSession(id)) return c.json({ error: "Session not found" }, 404);
  const limit = Number(c.req.query("limit") ?? 50);
  const inputs = loadHistory(id, limit);
  return c.json({ id, count: inputs.length, inputs });
});

// GET /api/v1/sessions/:id/stats — message count + context window
// + (when the agent is initialised) the live token count for the
// current checkpoint. `contextWindow` is the model's hard cap; the
// renderer draws a usage bar.
app.get("/:id/stats", async (c) => {
  const id = c.req.param("id");
  if (!getSession(id)) return c.json({ error: "Session not found" }, 404);
  const inputs = loadHistory(id, 10000);
  const messageCount = inputs.length;
  const modelId = getSession(id)!.config.model;
  const cfg = getModelConfig(modelId);
  const contextWindow = cfg?.model.contextWindow ?? 0;
  const maxTokens = cfg?.model.maxTokens ?? 0;
  // Best-effort: read live token count from the agent's checkpointer
  // when the agent runtime is up. Falls back to a heuristic based on
  // the message history length when the agent is cold.
  let currentTokens = 0;
  try {
    const { getCheckpointer } = await import("@/agents/checkpoint.js");
    const cp = getCheckpointer();
    const state = await cp.get({ configurable: { thread_id: id } });
    // StateValues is a record; serialise to estimate size.
    if (state) {
      currentTokens = JSON.stringify(state).length;
    }
  } catch { /* agent cold — fall through */ }
  if (!currentTokens) {
    currentTokens = inputs.reduce((sum, s) => sum + s.length, 0);
  }
  return c.json({
    id,
    messageCount,
    modelId,
    contextWindow,
    maxTokens,
    currentTokens,
    usage: contextWindow > 0 ? currentTokens / contextWindow : 0,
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

export default app;
