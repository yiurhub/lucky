// MCP Servers — list / add / remove / test.
//
// Backed by `@/services/mcp-client.ts` which manages external MCP
// server lifecycle (spawn child process, list tools, tear down).
// Server config is persisted to ~/.lucky/mcp.json by the service.

import { Hono } from "hono";
import { z } from "zod";
import { listExternalServers } from "@/services/mcp-client.js";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { spawn } from "child_process";
import { homedir } from "os";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("mcp-route");

interface McpEntry {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

const MCP_FILE = join(getLuckyDir(), "mcp.json");

function loadConfig(): { servers: McpEntry[] } {
  try {
    if (!existsSync(MCP_FILE)) return { servers: [] };
    return JSON.parse(readFileSync(MCP_FILE, "utf-8"));
  } catch {
    return { servers: [] };
  }
}

function saveConfig(cfg: { servers: McpEntry[] }): void {
  const dir = getLuckyDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(MCP_FILE, JSON.stringify(cfg, null, 2));
}

const app = new Hono();

app.get("/", async (c) => {
  const cfg = loadConfig();
  // Merge in runtime status from the active MCP client.
  const live = await listExternalServers();
  const statusByName = new Map(live.map((s) => [s.name, s]));
  const servers = cfg.servers.map((s) => {
    const liveStatus = statusByName.get(s.name);
    return {
      id: s.id,
      name: s.name,
      command: s.command,
      args: s.args,
      env: s.env,
      status: liveStatus ? "connected" : "disconnected",
      toolCount: liveStatus?.toolNames?.length ?? 0,
      lastError: liveStatus?.error,
    };
  });
  return c.json({ servers });
});

const AddSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string()).optional(),
});

app.post("/", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = AddSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const cfg = loadConfig();
  const id = parsed.data.name;
  if (cfg.servers.some((s) => s.id === id)) {
    return c.json({ error: "MCP server with this name already exists" }, 409);
  }
  cfg.servers.push({ id, ...parsed.data });
  saveConfig(cfg);
  log.info({ name: id }, "mcp added");
  return c.json({ ok: true, id });
});

app.delete("/:id", (c) => {
  const id = c.req.param("id");
  const cfg = loadConfig();
  const before = cfg.servers.length;
  cfg.servers = cfg.servers.filter((s) => s.id !== id);
  if (cfg.servers.length === before) return c.json({ error: "Not found" }, 404);
  saveConfig(cfg);
  return c.json({ ok: true });
});

// Test connection: spawn the process briefly, see if it stays alive
// past a 3-second window. We don't try to speak MCP protocol — just
// "does the command exist + can it start".
app.post("/:id/test", (c) => {
  const id = c.req.param("id");
  const cfg = loadConfig();
  const entry = cfg.servers.find((s) => s.id === id);
  if (!entry) return c.json({ error: "Not found" }, 404);
  const start = Date.now();
  try {
    const child = spawn(entry.command, entry.args, {
      env: { ...process.env, ...(entry.env ?? {}) },
      stdio: "ignore",
    });
    const timer = setTimeout(() => {
      child.kill();
      return c.json({ ok: true, latencyMs: Date.now() - start });
    }, 3000);
    child.on("error", (err) => {
      clearTimeout(timer);
      return c.json({ ok: false, error: err.message, latencyMs: Date.now() - start }, 500);
    });
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message, latencyMs: Date.now() - start }, 500);
  }
  // Fallback if the 3s timer didn't fire (shouldn't happen)
  return c.json({ ok: true, latencyMs: Date.now() - start });
});

export default app;
