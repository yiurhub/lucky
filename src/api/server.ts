import { Hono } from "hono";
import { cors } from "hono/cors";
import { Scalar } from "@scalar/hono-api-reference";
import { serve as honoServe } from "@hono/node-server";
import { Server as HttpServer } from "node:http";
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
import { attachEventsWebSocket } from "@/api/ws-events.js";
import { initTTS } from "@/services/tts.js";
import { cleanupMcpClients } from "@/services/mcp-client.js";
import { startup } from "@/utils/logger.js";
import { mountBoot, unmountBoot } from "@/tui/boot-renderer.js";
import { getActivePersona } from "@/services/persona.js";
import { config as cfg } from "@/config/index.js";

export async function serve(): Promise<void> {
  // Mount the Ink boot screen FIRST, before any phase.phase() call
  // below — the renderer polls `startup.getActivePhases()` on its
  // 80ms tick and re-renders, so any phase that lands after mount
  // appears immediately. If the caller is non-interactive (CI /
  // log capture), skip the Ink mount entirely and let phase()
  // populate state into the void.
  if (process.env.LUCKY_ANIM !== "0" && (process.env.LUCKY_ANIM === "1" || Boolean(process.stdout.isTTY))) {
    mountBoot(() => startup.getActivePhases(), {
      persona: getActivePersona().id,
      model: cfg.defaults.model.primary,
      port: getApiPort(),
    });
  } else {
    startup.info("starting up");
  }

  // Same backing services as the TUI/CLI entry point (src/index.ts):
  // filesystem, default persona + Live2D model, memory, agent runtime, cron.
  // Without these the lucky-live2d frontend reads an empty/stale
  // ~/.lucky/characters/lucky/persona.json and there's no model to load.
  // Idempotent (latch inside initCoreServices): the main entry has already
  // brought the stack up by the time `lucky serve` reaches here, so this is
  // normally a no-op. The first-call path is for callers who import serve()
  // directly from a script.
  await initCoreServices();

  // API-only additions: TTS for spoken responses + the session system.
  await initTTS();
  startup.ok("TTS ready");

  const sessions = await listSessions();
  startup.ok("sessions", `${sessions.length}`);

  // Pre-warm the hot read-side caches so the renderer's first
  // settings-panel paint (sessions list, usage aggregate, tools,
  // skills, personas) lands in the cache-hit path. Fire-and-forget;
  // the server binds below regardless and any pre-warm error is
  // swallowed — the worst case is a cold first request, which the
  // regular request path handles correctly.
  void prewarmHotCaches(sessions.map((s) => s.id));

  const port = getApiPort();
  const app = new Hono();

  app.use("*", cors());
  // Skip hono/logger (it does console.log on every request — sync
  // stdout I/O is 1-3 ms per request and stacks under high
  // concurrency). Roll a tiny replacement that only logs slow
  // requests (>50 ms) and non-2xx responses.
  app.use("*", async (c, next) => {
    const start = performance.now();
    await next();
    const ms = performance.now() - start;
    const status = c.res.status;
    if (ms > 50 || status >= 400) {
      logger("http").warn({ method: c.req.method, path: c.req.path, status, ms: Math.round(ms) }, "slow/err");
    }
  });
  // Process-wide in-flight cap. A backed-up chat queue (LLM /
  // TTS / MCP probe) must never bleed latency into the read-only
  // endpoints. The middleware is a fast 503 on overflow — slow
  // handlers keep running, no per-request timeout. The renderer
  // retries on 503; the cap is the bleed-stop, not a quality tax.
  app.use("*", async (c, next) => {
    try {
      return await withSlot(() => next());
    } catch (e: any) {
      if (e?.message === "server busy") {
        return c.json({ error: "Server busy, retry shortly" }, 503);
      }
      throw e;
    }
  });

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
  app.route("/api/v1/registries", registriesRoute);
  app.route("/api/v1/cron", cronRoute);
  app.route("/api/v1/personas", personasRoute);
  app.route("/api/v1/tasks", tasksRoute);
  app.route("/api/v1/models", modelsRoute);
  app.route("/api/v1/providers", providersRoute);
  app.route("/api/v1/usage", usageRoute);

  // Wait for the background phases (MCP / ollama / skills) to settle
  // so the summary tree reflects every outcome, not just the
  // synchronous ones. The HTTP listener binds below regardless — the
  // server is up; we just want the visual finish to be honest.
  await startup.whenIdle();
  // Give the boot screen one more poll + commit cycle to render the
  // final "ok" state before we drop the alt-screen. The Ink renderer
  // reads activePhases on a fixed 80ms tick and React commits the
  // resulting setPhases asynchronously — without this drain the user
  // sees the alt-screen's last frame (still "1/2 › connecting" for a
  // phase that just resolved to done) and the "✓ ready" line land in
  // the same glance, which reads as the server racing ahead of the
  // MCP client. 200ms covers the worst-case poll+commit at 80ms×1
  // + React render slack; the HTTP listener still binds right after
  // summary() so user-perceived startup latency barely changes.
  await new Promise<void>((resolve) => setTimeout(resolve, 200));
  // Unmount the Ink boot screen BEFORE the summary card prints, so
  // the card lands on the main screen buffer (Ink's alt-screen gets
  // dropped and the terminal returns to scrollback). Idempotent.
  unmountBoot();
  startup.summary(`http://localhost:${port}`, Date.now() - startup.bootStarted);

  // honoServe calls http.Server.listen() and returns a Promise that
  // resolves with the underlying server. EADDRINUSE doesn't reject
  // the promise — Node's http.Server emits it as an async 'error'
  // event after listen() returns, so a try/catch around honoServe
  // never sees it. We attach a one-shot 'error' handler that
  // surfaces the failure cleanly (and shuts the process down) so
  // the user gets an actionable message instead of the unhandled
  // 'error' event crash.
  const served = await honoServe({ fetch: app.fetch, port });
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
    // Other listen errors: re-throw so the existing global handler
    // logs the stack trace. Rare in practice (EACCES, ENOTFOUND).
    throw e;
  });
  if (served instanceof HttpServer) {
    attachEventsWebSocket(served);
  } else {
    // WebSocket events stream disabled in HTTP/2 mode — fall back to
    // the SSE endpoint at /api/v1/chat/events (registered as a no-op
    // here, left for backward compat with older clients).
    console.warn("ws-events: HTTP/2 server detected, skipping WS attach");
  }

  // Block until shutdown signal — prevents parseAsync from resolving
  // early. SIGINT/SIGTERM each: log the start, give the running HTTP
  // server a moment to drain in-flight requests, then close every live
  // stdio MCP connection via cleanupMcpClients() so the children get a
  // SIGTERM-and-quit cycle instead of being TerminateProcess'd
  // mid-close. Without the graceful path the third-party MCP servers
  // print raw KeyboardInterrupt tracebacks on the way down (their
  // anyio.run has no KeyboardInterrupt handler installed).
  await new Promise<void>((resolve) => {
    const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
      startup.info(`shutting down (${signal})`);
      // Give in-flight HTTP handlers ~500ms to settle, but cap so a
      // stuck request can't hold the process open forever.
      const drain = new Promise<void>((r) => setTimeout(r, 500));
      await Promise.race([drain, served?.close?.() ?? drain]);
      await cleanupMcpClients();
      resolve();
    };
    process.once("SIGINT", () => { void shutdown("SIGINT"); });
    process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
  });
  process.exit(0);
}

// Re-exports
export { createSession, getSession, listSessions, setActiveSession, getActiveSession } from "@/services/sessions.js";

/** Background cache warm-up. Hits the underlying service functions
 *  the hot routes depend on, so the first user request lands on a
 *  filled cache. Wrapped in try/catch — a single failure is logged
 *  but doesn't abort the rest. */
async function prewarmHotCaches(sessionIds: string[]): Promise<void> {
  try {
    const [{ computeSessionStats, loadAllHistoricalMessages, loadFullMessages },
           { listPersonas },
           { list: listSkills }] = await Promise.all([
      import("@/services/sessions.js"),
      import("@/services/persona.js"),
      import("@/services/skill.js"),
    ]);
    // Inner service caches first — the route-level outer caches
    // (sessions:list, usage:aggregate, tools:list, skills:list)
    // compose on top of these. Each call site is wrapped in
    // .catch() so one failure doesn't poison the batch.
    const tasks: Array<Promise<unknown>> = [
      Promise.resolve(listPersonas()),
      listSkills().catch(() => []),
      ...sessionIds.map((id) => computeSessionStats(id, false).catch(() => null)),
      ...sessionIds.map((id) => loadAllHistoricalMessages(id).catch(() => [])),
      ...sessionIds.map((id) => loadFullMessages(id).catch(() => [])),
    ];
    await Promise.allSettled(tasks);
  } catch (e) {
    startup.info(`prewarm: ${(e as Error).message}`);
  }
}
