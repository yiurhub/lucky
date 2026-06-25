import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { Scalar } from "@scalar/hono-api-reference";
import { serve as honoServe } from "@hono/node-server";
import { Server as HttpServer } from "node:http";
import { getApiPort } from "@/config/index.js";
import { initCoreServices } from "@/services/bootstrap.js";
import { listSessions } from "@/services/sessions.js";
import { openapiSpec } from "@/api/openapi.js";

import healthRoute from "@/api/routes/health.js";
import chatRoute from "@/api/routes/chat.js";
import ttsRoute from "@/api/routes/tts.js";
import sessionsRoute from "@/api/routes/sessions.js";
import configRoute from "@/api/routes/config.js";
import toolsRoute from "@/api/routes/tools.js";
import skillsRoute from "@/api/routes/skills.js";
import mcpRoute from "@/api/routes/mcp.js";
import cronRoute from "@/api/routes/cron.js";
import tasksRoute from "@/api/routes/tasks.js";
import modelsRoute from "@/api/routes/models.js";
import { attachEventsWebSocket } from "@/api/ws-events.js";
import { initTTS } from "@/services/tts.js";

export async function serve(): Promise<void> {
  console.log("Initializing lucky services...");

  // Same backing services as the TUI/CLI entry point (src/index.ts):
  // filesystem, default persona + Live2D model, memory, agent runtime, cron.
  // Without these the lucky-live2d frontend reads an empty/stale
  // ~/.lucky/characters/lucky/persona.json and there's no model to load.
  await initCoreServices();

  // API-only additions: TTS for spoken responses + the session system.
  await initTTS();
  console.log("\u2713 TTS service initialized");

  const sessions = listSessions();
  console.log(`\u2713 Session system initialized (${sessions.length} sessions)`);

  const port = getApiPort();
  const app = new Hono();

  app.use("*", cors());
  app.use(logger());

  // OpenAPI spec
  app.get("/openapi.json", (c) => c.json(openapiSpec));

  // Scalar docs
  app.get("/docs", Scalar({
    spec: { url: "/openapi.json" },
    theme: "purple",
    pageTitle: "Lucky API Docs",
  }));

  // Routes
  app.route("/health", healthRoute);
  app.route("/api/v1/chat", chatRoute);
  app.route("/api/v1/tts", ttsRoute);
  app.route("/api/v1/sessions", sessionsRoute);
  app.route("/api/v1/config", configRoute);
  app.route("/api/v1/tools", toolsRoute);
  app.route("/api/v1/skills", skillsRoute);
  app.route("/api/v1/mcp", mcpRoute);
  app.route("/api/v1/cron", cronRoute);
  app.route("/api/v1/tasks", tasksRoute);
  app.route("/api/v1/models", modelsRoute);

  console.log(`\n\ud83d\udfe2 lucky ready — http://localhost:${port}`);
  console.log(`   Docs:  http://localhost:${port}/docs`);
  console.log(`   Chat:  POST http://localhost:${port}/api/v1/chat`);
  console.log(`   TTS:   POST http://localhost:${port}/api/v1/tts`);

  // honoServe returns the underlying Node HTTP server (HTTP/1 by default).
  // We need it to attach the WebSocket upgrade handler for the events stream.
  // The return type is a union including Http2Server; narrow
  // to the http1 server at runtime — our default config never opts into
  // HTTP/2.
  const served = honoServe({ fetch: app.fetch, port });
  if (served instanceof HttpServer) {
    attachEventsWebSocket(served);
  } else {
    // WebSocket events stream disabled in HTTP/2 mode — fall back to
    // the SSE endpoint at /api/v1/chat/events (registered as a no-op
    // here, left for backward compat with older clients).
    console.warn("ws-events: HTTP/2 server detected, skipping WS attach");
  }

  // Block until shutdown signal — prevents parseAsync from resolving
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => { console.log("\nShutting down..."); resolve(); });
    process.once("SIGTERM", () => { console.log("\nShutting down..."); resolve(); });
  });
  process.exit(0);
}

// Re-exports
export { createSession, getSession, listSessions, setActiveSession, getActiveSession } from "@/services/sessions.js";
