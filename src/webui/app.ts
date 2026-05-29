/**
 * WebUI Server — Hono API + static frontend serving
 */
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { existsSync, readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { getApiPort } from "@/config/index.js";
import { handleMessage, initAgent } from "@/agents/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, "public");

export function createWebUIApp(): Hono {
  const app = new Hono();
  app.use("*", cors({ origin: "*" }));
  app.use(logger());

  // Static files from public/
  app.get("/assets/*", (c) => {
    const file = join(PUBLIC_DIR, c.req.path);
    if (existsSync(file)) {
      const ext = file.split(".").pop();
      const mime = ext === "js" ? "application/javascript" : ext === "css" ? "text/css" : ext === "html" ? "text/html" : "application/octet-stream";
      return new Response(readFileSync(file), { headers: { "Content-Type": mime } });
    }
    return c.notFound();
  });

  // Health
  app.get("/health", (c) => c.json({ status: "ok" }));

  // Chat API
  app.post("/api/chat", async (c) => {
    try {
      const { message, history } = await c.req.json();
      if (!message) return c.json({ error: "message required" }, 400);
      const { mode, response } = await handleMessage(message, { history });
      return c.json({ mode, response });
    } catch (e: any) { return c.json({ error: e.message }, 500); }
  });

  // Cron API
  app.get("/api/cron", async (c) => {
    const { listCronJobs } = await import("@/services/cron.js");
    return c.json({ jobs: await listCronJobs() });
  });
  app.post("/api/cron", async (c) => {
    const { name, schedule, task } = await c.req.json();
    const { addCronJob } = await import("@/services/cron.js");
    return c.json({ id: await addCronJob(name, schedule, task) });
  });

  // Serve index.html
  app.get("/*", (c) => {
    const indexPath = join(PUBLIC_DIR, "index.html");
    if (existsSync(indexPath)) return c.html(readFileSync(indexPath, "utf-8"));
    return c.text("Run: npx vite build --config src/webui/vite.config.ts");
  });

  return app;
}

export async function startWebUI(port?: number): Promise<void> {
  await initAgent();
  const listenPort = port || getApiPort();
  const app = createWebUIApp();

  console.log(`\n🟢 WebUI server ready!`);
  console.log(`   URL: http://localhost:${listenPort}`);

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
  }).listen(listenPort);
}
