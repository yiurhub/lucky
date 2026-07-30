import { Hono } from "hono";
import { isAgentInitialized } from "@/agents/index.js";
import { listSessions } from "@/services/session/sessions.js";

const app = new Hono();

app.get("/", async (c) => {
  return c.json({
    status: "ok",
    agent: isAgentInitialized() ? "ready" : "not_initialized",
    sessions: (await listSessions()).length,
  });
});

export default app;
