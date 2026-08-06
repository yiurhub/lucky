import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { invoke, initAgent, isAgentInitialized, getAgentState, getAgentStateHistory, updateAgentState } from "@/agents/index.js";
import { getCheckpointer } from "@/agents/checkpoint/index.js";
import { loadConfig } from "@/config/index.js";
import { getEffectiveModelConfig } from "@/services/providers/providers.js";
import { setSessionCwd } from "@/services/session/sessions.js";
import { touchSessionPrompt } from "@/services/session/index.js";
import { ChatRequestSchema } from "@/api/schemas.js";
import { cachedJsonString } from "@/services/bootstrap/cache.js";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("chat-route");

const app = new Hono();

// POST /api/v1/chat — main chat endpoint (streaming + non-streaming + resume)
// The endpoint handles three call shapes through one route:
//   - normal turn:   { sessionId, message, stream?, tools?, system? }
//   - resume turn:   { sessionId, message, resume: { behavior: "allow"|"deny", option?: "accept-once"|"accept-session"|"reject", feedback?, selected?, custom? } }
// When `resume` is present, the agent continues from its last interrupt
// point (tool approval or ask tool) instead of starting a new turn.
//
// All responses — including validation errors — go through the same
// SSE channel when the client asked for a stream. The renderer's
// fetchEventSource aborts on a non-text/event-stream content-type, so
// falling back to c.json() for errors would silently drop the request
// from the user's perspective; SSE keeps the error visible.
app.post("/", async (c) => {
  const parsed = ChatRequestSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    if (parsed.error.issues.length) log.warn({ issues: parsed.error.issues }, "chat schema rejected");
    const wantsStream = (await c.req.json().catch(() => ({})))?.stream === true;
    if (wantsStream) {
      return streamSSE(c, async (sse) => {
        await sse.writeSSE({ data: JSON.stringify({ error: "Invalid request", details: parsed.error.issues }) });
        await sse.writeSSE({ data: "[DONE]" });
      });
    }
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  if (!isAgentInitialized()) await initAgent();

  if (body.stream) {
    return streamSSE(c, async (sse) => {
      // Plumb the client's disconnect through to the LLM fetch — without
      // this, a hanging stream keeps burning the event loop until the
      // provider-side timeout (120s) releases the open connection, and
      // every other request on the same server stalls behind it.
      const controller = new AbortController();
      let closed = false;
      sse.onAbort(() => {
        closed = true;
        if (!controller.signal.aborted) controller.abort();
      });
      // Latch to guard writes against a closed controller — Hono doesn't
      // expose a public `closed` flag in this version, so we mirror it
      // through the abort callback plus a write-side catch.
      const safeWriteSSE = async (data: string): Promise<void> => {
        if (closed) return;
        try { await sse.writeSSE({ data }); } catch { closed = true; }
      };

      try {
        if (body.cwd) await setSessionCwd(body.sessionId, body.cwd).catch(() => {});
        if (!body.continue && !body.resume && body.message) void touchSessionPrompt(body.sessionId, body.message).catch(() => {});
        const gen = await invoke(body.continue ? "" : (body.resume ? "" : body.message), {
          sessionId: body.sessionId,
          streaming: true,
          tools: body.tools,
          content: body.content,
          system: body.system,
          signal: controller.signal,
          // No `onChunk` here — `processStream` is a pure generator and the
          // route consumes chunks via `for await` below. Setting onChunk
          // too would double-write every chunk to the SSE stream. Peer
          // chunks emitted by the subagent tool's `forwardChunk` carry
          // `agent` on the StreamChunk so the renderer routes them into
          // per-peer bubbles; that's handled inside `processStream`'s tag().
          ...(body.resume ? { resume: body.resume } : {}),
          ...(body.continue ? { continue: true } : {}),
          ...(body.userMessageId && !body.continue ? { userMessageId: body.userMessageId } : {}),
        });
        // Hermes SSE keepalive parity: every 30s of silence write an SSE
        // comment frame (`: keepalive\n\n`) so a proxy/nginx between client
        // and server doesn't drop the long-thinking connection on its idle
        // timeout. `:`-prefixed lines are ignored by every SSE parser. The
        // generator is iterated manually so a gap between chunks races the
        // keepalive timer.
        const KEEPALIVE_MS = 30_000;
        const iter = gen[Symbol.asyncIterator]();
        while (!closed) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const keepalive = new Promise<"ka">((resolve) => { timer = setTimeout(() => resolve("ka"), KEEPALIVE_MS); });
          let step: IteratorResult<any> | "ka";
          try {
            step = await Promise.race([iter.next(), keepalive]);
          } catch (e) {
            if (timer) clearTimeout(timer);
            throw e;
          }
          if (timer) clearTimeout(timer);
          if (step === "ka") {
            try { await sse.write(": keepalive\n\n"); } catch { closed = true; }
            continue;
          }
          if (step.done) break;
          await safeWriteSSE(JSON.stringify(step.value));
        }
        await safeWriteSSE("[DONE]");
      } catch (e: any) {
        if (controller.signal.aborted) return; // client gone — silence the error
        await safeWriteSSE(JSON.stringify({ error: e.message }));
      }
    });
  }

  try {
    // Non-streaming: cap the per-call budget just under the SDK timeout
    // (120 s) so a stuck request can't pin a node waiter indefinitely. If
    // the signal fires we surface a clean 503 instead of the SDK's
    // timeout-shaped error message.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 110_000);
    if (body.cwd) await setSessionCwd(body.sessionId, body.cwd).catch(() => {});
    if (!body.continue && !body.resume && body.message) void touchSessionPrompt(body.sessionId, body.message).catch(() => {});
    const response = await invoke(body.continue ? "" : (body.resume ? "" : body.message), {
      sessionId: body.sessionId,
      streaming: false,
      tools: body.tools,
      content: body.content,
      system: body.system,
      signal: controller.signal,
      ...(body.resume ? { resume: body.resume } : {}),
    }) as string;
    clearTimeout(timer);
    return c.json({ response, sessionId: body.sessionId });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// GET /api/v1/chat/health — agent + model + db status
app.get("/health", async (c) => {
  const config = loadConfig();
  const modelId = config.defaults?.model?.primary || "";
  const modelInfo = getEffectiveModelConfig(modelId);

  const health: any = {
    status: "ok",
    agent: isAgentInitialized(),
    model: modelId,
    modelConfigured: !!modelInfo,
    contextWindow: modelInfo?.model?.contextWindow ?? null,
  };

  // DB stats
  try {
    const cp = getCheckpointer();
    health.db = cp.stats;
  } catch { health.db = { error: "unavailable" }; }

  // Agent reachability ping: a cheap checkpoint read confirms the loop +
  //  store are live (no full LLM round-trip). Same intent as the old graph
  //  `.getState` probe — verify the runtime answers, not model quality.
  if (isAgentInitialized()) {
    try {
      const start = Date.now();
      await getAgentState("_health_");
      health.llm = { status: "available" };
      health.llmLatencyMs = Date.now() - start;
    } catch (e: any) {
      health.llm = { status: "error", message: e.message };
    }
  } else {
    health.llm = { status: "not_initialized" };
  }

  const allOk = health.agent && health.modelConfigured && health.llm?.status !== "error";
  return c.json({ ...health, status: allOk ? "ok" : "degraded" }, allOk ? 200 : 503);
});

// GET /api/v1/chat/state/:sessionId — current checkpoint state. mtime-cached
// against the per-session checkpoints.db so repeated polls (the renderer
// shows a task panel that pings this) skip the SQLite roundtrip.
app.get("/state/:sessionId", async (c) => {
  if (!isAgentInitialized()) return c.json({ error: "Not initialized" }, 503);
  const id = c.req.param("sessionId");
  const db = join(getLuckyDir(), "sessions", id, "checkpoints.db");
  const body = await cachedJsonString(`chat:state:${id}`, [db], async () => {
    const state = await getAgentState(id);
    return state ?? { error: "No state" };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

// GET /api/v1/chat/state/:sessionId/history — checkpoint lineage
app.get("/state/:sessionId/history", async (c) => {
  if (!isAgentInitialized()) return c.json({ error: "Not initialized" }, 503);
  const id = c.req.param("sessionId");
  const db = join(getLuckyDir(), "sessions", id, "checkpoints.db");
  const body = await cachedJsonString(`chat:state:${id}:history`, [db], async () =>
    await getAgentStateHistory(id),
  );
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

// PUT /api/v1/chat/state/:sessionId — manual state update (debug)
app.put("/state/:sessionId", async (c) => {
  if (!isAgentInitialized()) return c.json({ error: "Not initialized" }, 503);
  const body = await c.req.json();
  const result = await updateAgentState(c.req.param("sessionId"), body.values, body.asNode);
  return c.json(result);
});

// Note: the events stream (cron:result, task:result, …) is now a
// WebSocket endpoint, not an SSE route. See src/api/ws-events.ts — the
// upgrade handler is attached to the HTTP server in server.ts so any
// HTTP-level middleware (CORS, logger, etc.) still applies to the
// upgrade request. Clients connect to
//   ws://<host>:<port>/api/v1/chat/events
// and receive `{ event, data }` text frames.

export default app;
