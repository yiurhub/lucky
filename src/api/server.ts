import { Hono } from "hono";
import { cors } from "hono/cors";
import { compress } from "hono/compress";
import { Scalar } from "@scalar/hono-api-reference";
import { serve as honoServe } from "@hono/node-server";
import { Server as HttpServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import cluster from "node:cluster";
import { availableParallelism } from "node:os";
import { getApiPort } from "@/config/index.js";
import { initCoreServices } from "@/services/bootstrap.js";
import { listSessions } from "@/services/sessions.js";
import { openapiSpec } from "@/api/openapi.js";
import { withSlot } from "@/api/concurrency.js";
import logger from "@/utils/logger.js";

import healthRoute from "@/api/routes/health.js";
import chatRoute from "@/api/routes/chat.js";
import ttsRoute from "@/api/routes/tts.js";
import sessionsRoute from "@/api/routes/sessions.js";
import configRoute from "@/api/routes/config.js";
import toolsRoute from "@/api/routes/tools.js";
import skillsRoute from "@/api/routes/skills.js";
import mcpRoute from "@/api/routes/mcp.js";
import registriesRoute from "@/api/routes/registry.js";
import cronRoute from "@/api/routes/cron.js";
import personasRoute from "@/api/routes/persona.js";
import tasksRoute from "@/api/routes/tasks.js";
import modelsRoute from "@/api/routes/model.js";
import providersRoute from "@/api/routes/provider.js";
import usageRoute from "@/api/routes/usage.js";
import agentsRoute from "@/api/routes/agents.js";
import live2dRoute from "@/api/routes/live2d.js";
import permissionsRoute from "@/api/routes/permissions.js";
import { attachEventsWebSocket } from "@/api/ws-events.js";
import { initTTS } from "@/services/tts.js";
import { cleanupMcpClients } from "@/services/mcp-client.js";
import { startup } from "@/utils/logger.js";
import { mountBoot, unmountBoot, updateBootMeta } from "@/tui/boot/index.js";
import { getActivePersona } from "@/services/persona.js";
import { config as cfg } from "@/config/index.js";

export async function serve(): Promise<void> {
  // Single process + Node `worker_threads` for the heavy CPU path
  // (/usage/aggregate). HTTP server, boot animation, single TTY log
  // — all as before. CPU-bound work runs on a Node Worker that gets
  // its OWN stdio (not inherited from us), so its logs cannot leak
  // here. When cluster.isPrimary && N>1 is unreachable (because we
  // don't fork), no workers exist to mass-emit logs.
  const useAnim = process.env.LUCKY_ANIM !== "0"
    && (process.env.LUCKY_ANIM === "1" || Boolean(process.stdout.isTTY));
  // Mount boot screen IMMEDIATELY at serve() entry — before any I/O.
  // The first paint shows just the logo; bgPhases fill in as
  // initCoreServices runs its synchronous prefix. Mounting behind
  // loadConfig/initPermissionStore added seconds on cold caches.
  if (useAnim) mountBoot();
  else startup.info("starting up");

  void initCoreServices();
  await initTTS();

  // Meta arrives after bind-level config reads settle. Cheap re-render.
  if (useAnim) {
    updateBootMeta({
      persona: (await getActivePersona()).id,
      model: cfg.defaults.model.primary,
      port: getApiPort(),
    });
  }
  const sessions = await listSessions();

  const port = getApiPort();
  const app = new Hono();

  app.use("*", cors());
  app.use("*", compress());
  app.use("*", async (c, next) => {
    const start = performance.now();
    await next();
    const ms = performance.now() - start;
    if (ms > 50 || c.res.status >= 400) {
      logger("http").warn({ method: c.req.method, path: c.req.path, status: c.res.status, ms: Math.round(ms) }, "slow/err");
    }
  });
  app.use("*", async (c, next) => {
    // Bypass concurrency slot for chat (long-running streams are expected) and
    // for agent message streams (peer dispatch should not starve read endpoints).
    if (c.req.path.startsWith("/api/v1/chat") ||
        c.req.path.match(/^\/api\/v1\/agents\/[^/]+\/messages$/)) return next();
    try {
      return await withSlot(() => next());
    } catch (e: any) {
      if (e?.message === "server busy") return c.json({ error: "Server busy, retry shortly" }, 503);
      throw e;
    }
  });

  // Brand icon (hermes convention: public/favicon.ico) — read once at boot
  // so favicon requests never touch disk. The same file doubles as the
  // Electron window icon and the console-window icon.
  const iconBuf = await readFile(
    fileURLToPath(new URL("../../public/favicon.ico", import.meta.url)),
  ).catch(() => null);
  if (iconBuf) {
    const iconBytes = new Uint8Array(iconBuf);
    const iconHeaders = { "Content-Type": "image/x-icon", "Cache-Control": "public, max-age=86400" };
    app.get("/favicon.ico", (c) => c.body(iconBytes, 200, iconHeaders));
  }
  app.get("/openapi.json", (c) => c.json(openapiSpec));
  app.get("/docs", Scalar({ spec: { url: "/openapi.json" }, theme: "purple", pageTitle: "Lucky API Docs", favicon: "/favicon.ico" }));
  app.route("/health", healthRoute);
  app.route("/api/v1/chat", chatRoute);
  app.route("/api/v1/tts", ttsRoute);
  app.route("/api/v1/sessions", sessionsRoute);
  app.route("/api/v1/config", configRoute);
  app.route("/api/v1/tools", toolsRoute);
  app.route("/api/v1/skills", skillsRoute);
  app.route("/api/v1/mcp", mcpRoute);
  app.route("/api/v1/registries", registriesRoute);
  app.route("/api/v1/cron", cronRoute);
  app.route("/api/v1/personas", personasRoute);
  app.route("/api/v1/tasks", tasksRoute);
  app.route("/api/v1/models", modelsRoute);
  app.route("/api/v1/providers", providersRoute);
  app.route("/api/v1/usage", usageRoute);
  app.route("/api/v1/agents", agentsRoute);
  app.route("/api/v1/live2d", live2dRoute);
  app.route("/api/v1/permissions", permissionsRoute);

  const served = (await honoServe({ fetch: app.fetch, port })) as HttpServer | undefined;
  served?.on("error", (e) => {
    const err = e as NodeJS.ErrnoException;
    if (err.code === "EADDRINUSE") {
      console.error(`\n✗ port ${port} already in use.`);
      console.error(`  another lucky serve is running, or a previous`);
      console.error(`  instance didn't release the port. find it with:`);
      console.error(`    netstat -ano | grep :${port}`);
      console.error(`  then: taskkill /F /PID <pid>`);
      process.exit(1);
    }
    throw e;
  });
  if (served instanceof HttpServer) attachEventsWebSocket(served);

  const readyMs = Date.now() - startup.bootStarted;
  void prewarmHotCaches(sessions.map((s) => s.id));

  await startup.whenIdle();
  await new Promise<void>((resolve) => setTimeout(resolve, 200));
  unmountBoot();
  if (!useAnim) startup.summary(`http://localhost:${port}`, readyMs);

  await new Promise<void>((resolve) => {
    const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
      // Node registers a default SIGINT/SIGTERM handler that calls
      // process.exit(130). Strip it BEFORE installing ours so the exit
      // code stays 0 (set explicitly below) instead of being raced by
      // Node's internal listener.
      process.removeAllListeners("SIGINT");
      process.removeAllListeners("SIGTERM");
      process.exitCode = 0;
      startup.info(`shutting down (${signal})`);
      const drain = new Promise<void>((r) => setTimeout(r, 500));
      await Promise.race([drain, served?.close?.() ?? drain]);
      await cleanupMcpClients();
      resolve();
    };
    process.on("SIGINT", () => { void shutdown("SIGINT"); });
    process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
  });
  process.exit(0);
}

export { createSession, getSession, listSessions, setActiveSession, getActiveSession } from "@/services/sessions.js";

async function prewarmHotCaches(sessionIds: string[]): Promise<void> {
  try {
    const [{ computeSessionStats, loadFullMessages },
           { listPersonas },
           { list: listSkills }] = await Promise.all([
      import("@/services/sessions.js"),
      import("@/services/persona.js"),
      import("@/services/skill.js"),
    ]);
    await Promise.all([
      Promise.resolve(listPersonas()),
      listSkills().catch(() => []),
    ]);
    for (const id of sessionIds) {
      await new Promise<void>((r) => setImmediate(r));
      await Promise.all([
        computeSessionStats(id, false).catch(() => null),
        loadFullMessages(id).catch(() => []),
      ]);
    }
  } catch (e) {
    startup.info(`prewarm: ${(e as Error).message}`);
  }
}

