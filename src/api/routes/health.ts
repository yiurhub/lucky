import { Hono } from "hono";
import { isAgentInitialized } from "@/agents/index.js";
import { listSessions } from "@/services/session.js";
import { listActiveSessions } from "@/services/websocket.js";

const app = new Hono();

app.get("/", (c) => {
  return c.json({
    status: "ok",
    agent: isAgentInitialized() ? "ready" : "not_initialized",
    connections: listActiveSessions().length,
    sessions: listSessions().length,
  });
});

export default app;
