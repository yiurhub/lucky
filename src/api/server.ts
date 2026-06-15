import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { Scalar } from "@scalar/hono-api-reference";
import { serve as honoServe } from "@hono/node-server";
import { getApiPort } from "@/config/index.js";
import { initFilesystem } from "@/services/filesystem.js";
import { initMemory } from "@/services/memory.js";
import { initCron } from "@/services/cron.js";
import { initAgent } from "@/agents/index.js";
import { listSessions } from "@/services/session.js";
import { openapiSpec } from "@/api/openapi.js";

import healthRoute from "@/api/routes/health.js";
import chatRoute from "@/api/routes/chat.js";
import ttsRoute from "@/api/routes/tts.js";
import { initTTS } from "@/services/tts.js";

export async function serve(): Promise<void> {
  console.log("Initializing lucky services...");

  await initFilesystem("main");
  console.log("\u2713 Filesystem initialized");

  await initMemory();
  console.log("\u2713 Memory system initialized");

  await initCron();
  console.log("\u2713 Cron scheduler initialized");

  await initAgent();
  console.log("\u2713 Agent runtime initialized");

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

  console.log(`\n\ud83d\udfe2 lucky ready — http://localhost:${port}`);
  console.log(`   Docs:  http://localhost:${port}/docs`);
  console.log(`   Chat:  POST http://localhost:${port}/api/v1/chat`);
  console.log(`   TTS:   POST http://localhost:${port}/api/v1/tts`);

  honoServe({ fetch: app.fetch, port });

  // Block until shutdown signal — prevents parseAsync from resolving
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => { console.log("\nShutting down..."); resolve(); });
    process.once("SIGTERM", () => { console.log("\nShutting down..."); resolve(); });
  });
  process.exit(0);
}

// Re-exports
export { createSession, getSession, listSessions, setActiveSession, getActiveSession } from "@/services/session.js";
