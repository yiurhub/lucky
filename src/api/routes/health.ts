import { Hono } from "hono";
import { isAgentInitialized } from "@/agents/index.js";
import { listSessions } from "@/services/sessions.js";

const app = new Hono();

app.get("/", (c) => {
  return c.json({
    status: "ok",
    agent: isAgentInitialized() ? "ready" : "not_initialized",
    sessions: listSessions().length,
  });
});

export default app;
