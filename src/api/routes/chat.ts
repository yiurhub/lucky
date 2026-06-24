import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { invoke, initAgent, isAgentInitialized, getAgentState, getAgentStateHistory, updateAgentState, getChatAgent } from "@/agents/index.js";
import { getCheckpointer } from "@/agents/checkpoint.js";
import { loadConfig, getModelConfig } from "@/config/index.js";
import { ChatRequestSchema } from "@/api/schemas.js";
import { z } from "zod";

const app = new Hono();

// POST /api/v1/chat — main chat endpoint (streaming + non-streaming)
app.post("/", async (c) => {
  const parsed = ChatRequestSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  if (!isAgentInitialized()) await initAgent();

  // SSE streaming
  if (body.stream) {
    return streamSSE(c, async (sse) => {
      sse.onAbort(() => {});
      try {
        const gen = await invoke(body.message, {
          sessionId: body.sessionId,
          streaming: true,
          tools: body.tools,
          system: body.system,
        });
        for await (const chunk of gen) {
          if (typeof chunk === "string") {
            await sse.writeSSE({ data: JSON.stringify({ token: chunk }) });
          } else {
            await sse.writeSSE({ data: JSON.stringify(chunk) });
          }
        }
        await sse.writeSSE({ data: "[DONE]" });
      } catch (e: any) {
        await sse.writeSSE({ data: JSON.stringify({ error: e.message }) });
      }
    });
  }

  // Non-streaming
  try {
    const response = await invoke(body.message, {
      sessionId: body.sessionId,
      streaming: false,
      tools: body.tools,
      system: body.system,
    }) as string;
    return c.json({ response, sessionId: body.sessionId });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

const ResumeSchema = z.object({
  sessionId: z.string(),
  approved: z.boolean(),
  feedback: z.string().optional(),
  stream: z.boolean().optional(),
});

// POST /api/v1/chat/resume — resume after tool approval interrupt
app.post("/resume", async (c) => {
  const parsed = ResumeSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  if (!isAgentInitialized()) await initAgent();

  if (body.stream) {
    return streamSSE(c, async (sse) => {
      sse.onAbort(() => {});
      try {
        const gen = await invoke("", {
          sessionId: body.sessionId,
          streaming: true,
          resume: { approved: body.approved, feedback: body.feedback },
        });
        for await (const chunk of gen) {
          if (typeof chunk === "string") {
            await sse.writeSSE({ data: JSON.stringify({ token: chunk }) });
          } else {
            await sse.writeSSE({ data: JSON.stringify(chunk) });
          }
        }
        await sse.writeSSE({ data: "[DONE]" });
      } catch (e: any) {
        await sse.writeSSE({ data: JSON.stringify({ error: e.message }) });
      }
    });
  }

  try {
    const response = await invoke("", {
      sessionId: body.sessionId,
      streaming: false,
      resume: { approved: body.approved, feedback: body.feedback },
    }) as string;
    return c.json({ response, sessionId: body.sessionId });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// GET /api/v1/chat/health — agent + model + db status
app.get("/health", async (c) => {
  const config = loadConfig();
  const modelId = config.defaults?.model?.primary || "";
  const modelInfo = getModelConfig(modelId);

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

  // LLM ping: quick non-streaming call
  if (isAgentInitialized()) {
    try {
      const start = Date.now();
      const graph = getChatAgent();
      if (graph) {
        await graph.getState({ configurable: { thread_id: "_health_" } });
        health.llm = { status: "available" }; // Agent reachable
      }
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

// GET /api/v1/chat/state/:sessionId — current checkpoint state
app.get("/state/:sessionId", async (c) => {
  if (!isAgentInitialized()) return c.json({ error: "Not initialized" }, 503);
  const state = await getAgentState(c.req.param("sessionId"));
  return c.json(state ?? { error: "No state" });
});

// GET /api/v1/chat/state/:sessionId/history — checkpoint lineage
app.get("/state/:sessionId/history", async (c) => {
  if (!isAgentInitialized()) return c.json({ error: "Not initialized" }, 503);
  const history = await getAgentStateHistory(c.req.param("sessionId"));
  return c.json(history);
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
