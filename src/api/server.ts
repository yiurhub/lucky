import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { getApiPort } from "@/config/index.js";
import { initFilesystem } from "@/services/filesystem.js";
import { initMemory } from "@/services/memory.js";
import { initCron } from "@/services/cron.js";
import { initAgent, isAgentInitialized } from "@/agents/index.js";
import {
  startWebSocketServer,
  registerConnection,
  unregisterConnection,
  handleWSMessage,
  listActiveSessions,
} from "@/services/websocket.js";
import {
  createSession,
  getSession,
  listSessions,
  setActiveSession,
  getActiveSession,
  getSessionHistory,
  deleteSession,
} from "@/services/session.js";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";

// Session management API routes
const sessionApp = new Hono();

// List all sessions
sessionApp.get("/sessions", (c) => {
  const sessions = listSessions();
  return c.json({ sessions });
});

// Get specific session
sessionApp.get("/sessions/:id", (c) => {
  const id = c.req.param("id");
  const session = getSession(id);

  if (!session) {
    return c.json({ error: "Session not found" }, 404);
  }

  return c.json({ session });
});

// Create new session
sessionApp.post("/sessions", async (c) => {
  const body = await c.req.json();
  const { name, model } = body;

  const session = createSession(name, undefined, model);
  return c.json({ session }, 201);
});

// Delete session
sessionApp.delete("/sessions/:id", (c) => {
  const id = c.req.param("id");
  const success = deleteSession(id);

  if (!success) {
    return c.json({ error: "Session not found" }, 404);
  }

  return c.json({ success: true });
});

// Get session history
sessionApp.get("/sessions/:id/history", (c) => {
  const id = c.req.param("id");
  const limit = c.req.query("limit");

  const history = getSessionHistory(id, limit ? parseInt(limit) : undefined);

  return c.json({ history });
});

// Switch active session
sessionApp.post("/sessions/:id/activate", (c) => {
  const id = c.req.param("id");
  setActiveSession(id);
  const s = getSession(id);
  if (!s) {
    return c.json({ error: "Session not found" }, 404);
  }

  return c.json({ success: true });
});

// Get active session
sessionApp.get("/sessions/active", (c) => {
  const session = getActiveSession() || null;

  if (!session) {
    return c.json({ session: null });
  }

  return c.json({ session });
});

// Health check
const healthApp = new Hono();

healthApp.get("/health", (c) => {
  return c.json({
    status: "ok",
    agent: isAgentInitialized() ? "ready" : "not_initialized",
    connections: listActiveSessions().length,
    sessions: listSessions().length,
  });
});

// WebSocket handler (placeholder - actual WS requires runtime-specific handling)
const wsApp = new Hono();

// WebSocket endpoint - handles session_id query param for recovery
wsApp.use("/v1/chat", async (c) => {
  const url = new URL(c.req.url);
  const sessionId = url.searchParams.get("session_id");

  // Check for WebSocket upgrade
  const upgrade = c.req.header("Upgrade");

  if (!upgrade || upgrade !== "websocket") {
    // Return API documentation for non-upgrade requests
    return c.json({
      endpoint: "/v1/chat",
      method: "WebSocket",
      description: "WebSocket endpoint for chat streaming",
      query_params: {
        session_id: "optional - provide to recover existing session",
      },
      message_format: {
        type: "message",
        content: "string (required)",
        session_id: "string (optional)",
        stream: "boolean (optional)",
      },
      response_types: ["token", "tool_call", "tool_result", "done", "error", "session_info"],
    });
  }

  // WebSocket upgrade would be handled by Bun.serve or similar
  return c.json({ error: "WebSocket upgrade required" }, 426);
});

export async function serve(): Promise<void> {
  console.log("Initializing lucky services...");

  // Initialize filesystem
  await initFilesystem("main");
  console.log("✓ Filesystem initialized");

  // Initialize memory
  await initMemory();
  console.log("✓ Memory system initialized");

  // Initialize cron scheduler
  await initCron();
  console.log("✓ Cron scheduler initialized");

  // Initialize agent
  await initAgent();
  console.log("✓ Agent runtime initialized");

  // Initialize session storage
  const sessions = listSessions();
  console.log(`✓ Session system initialized (${sessions.length} sessions)`);

  // Start HTTP/WebSocket server
  const app = new Hono();

  app.use("*", cors());
  app.use(logger());

  // Mount sub-apps
  app.route("/api/v1", sessionApp);
  app.route("/api/v1/ws", wsApp);
  app.route("/health", healthApp);

  const port = getApiPort();

  console.log(`\n🟢 lucky is ready! API on port ${port}`);
  console.log(`   WebSocket: ws://localhost:${port}/v1/chat`);
  console.log(`   Sessions:  http://localhost:${port}/api/v1/sessions`);
  console.log(`   Health:    http://localhost:${port}/health`);

  // Start server using Node.js built-in http
  const { createServer } = await import("node:http");
  createServer((req, res) => {
    const url = `http://${req.headers.host || "local"}${req.url}`;
    const body: Buffer[] = [];
    req.on("data", (chunk: Buffer) => body.push(chunk));
    req.on("end", async () => {
      const init: RequestInit = { method: req.method || "GET", headers: req.headers as any };
      if (body.length) init.body = Buffer.concat(body);
      const honoRes = await app.fetch(new Request(url, init));
      res.writeHead(honoRes.status, Object.fromEntries(honoRes.headers.entries()));
      res.end(await honoRes.text());
    });
  }).listen(port);
}

export { startWebSocketServer } from "@/services/websocket.js";
export { createSession, getSession, listSessions, setActiveSession, getActiveSession } from "@/services/session.js";
export { registerConnection, unregisterConnection, handleWSMessage } from "@/services/websocket.js";
