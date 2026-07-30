import { Hono } from "hono";
import { Scalar } from "@scalar/hono-api-reference";
import { serve as honoServe } from "@hono/node-server";
import { Server as HttpServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import cluster from "node:cluster";
import { availableParallelism } from "node:os";
import { getApiPort } from "@/config/index.js";
import { initCoreServices } from "@/services/bootstrap/bootstrap.js";
import { listSessions } from "@/services/session/sessions.js";
import { openapiSpec } from "@/api/openapi.js";
import { corsMiddleware, compressMiddleware, slowLogMiddleware, withSlotMiddleware } from "@/api/middleware/index.js";
import logger from "@/utils/logger.js";

import { coreRouter } from "@/api/routes/core/index.js";
import { chatRouter } from "@/api/routes/chat/index.js";
import { sessionRouter } from "@/api/routes/session/index.js";
import { capabilityRouter } from "@/api/routes/capability/index.js";
import { orgRouter } from "@/api/routes/org/index.js";
import { attachEventsWebSocket } from "@/api/ws-events.js";
import { initTTS } from "@/services/tts/tts.js";
import { cleanupMcpClients } from "@/services/mcp/index.js";
import { startup } from "@/utils/logger.js";
import { mountBoot, unmountBoot, updateBootMeta } from "@/tui/boot/index.js";
import { getActivePersona } from "@/services/persona/persona.js";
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

  app.use("*", corsMiddleware);
  app.use("*", compressMiddleware);
  app.use("*", slowLogMiddleware);
  app.use("*", withSlotMiddleware);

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
  app.route("/", coreRouter);
  app.route("/", chatRouter);
  app.route("/", sessionRouter);
  app.route("/", capabilityRouter);
  app.route("/", orgRouter);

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

export { createSession, getSession, listSessions, setActiveSession, getActiveSession } from "@/services/session/sessions.js";

async function prewarmHotCaches(sessionIds: string[]): Promise<void> {
  try {
    const [{ computeSessionStats, loadFullMessages },
           { listPersonas },
           { list: listSkills }] = await Promise.all([
      import("@/services/session/sessions.js"),
      import("@/services/persona/persona.js"),
      import("@/services/skills/skill.js"),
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

