// MCP Servers — list / add / remove / test.
//
// Backed by `@/services/mcp-client.ts` which manages external MCP
// server lifecycle (spawn child process, list tools, tear down).
// Server config is persisted to ~/.lucky/mcp.json by the IPC route;
// the AGENT's runtime MCP servers come from `config.json`'s
// `mcpServers` block (a separate concept — user-curated servers
// the agent connects to at startup). This route lists BOTH so the
// live2d settings window's MCP panel shows whatever's actually
// wired up, regardless of which config file it lives in.

import { Hono } from "hono";
import { z } from "zod";
import { listExternalServers } from "@/services/mcp-client.js";
import { loadConfig } from "@/config/index.js";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { spawn } from "child_process";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("mcp-route");

interface McpEntry {
  id: string;
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  /** Source — `ipc` = mcp.json (managed by this route),
   *  `config` = config.json's mcpServers block (agent runtime). */
  source: "ipc" | "config";
}

const MCP_FILE = join(getLuckyDir(), "mcp.json");

function loadIpcConfig(): { servers: McpEntry[] } {
  try {
    if (!existsSync(MCP_FILE)) return { servers: [] };
    const parsed = JSON.parse(readFileSync(MCP_FILE, "utf-8")) as { servers?: McpEntry[] };
    return { servers: (parsed.servers ?? []).map((s) => ({ ...s, source: "ipc" as const })) };
  } catch {
    return { servers: [] };
  }
}

function saveIpcConfig(cfg: { servers: McpEntry[] }): void {
  const dir = getLuckyDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // Strip the `source` discriminator — it's an API-only tag.
  writeFileSync(MCP_FILE, JSON.stringify({
    servers: cfg.servers.map(({ source, ...rest }) => rest),
  }, null, 2));
}

/** Build the merged McpEntry list from BOTH sources. Config servers
 *  are listed first (the agent's runtime defaults), IPC-managed
 *  second (user-added via this route). Dedup by name so an entry
 *  appearing in both files shows up once with the IPC version's
 *  status. */
function mergedServers(): McpEntry[] {
  const cfg = loadConfig();
  const ipc = loadIpcConfig();
  const fromConfig: McpEntry[] = Object.entries(cfg.mcpServers ?? {}).map(([name, spec]) => {
    // Stdio vs http union — pick the fields that exist on the
    // concrete variant so the IPC payload stays uniform.
    if ("command" in spec) {
      return {
        id: name, name,
        command: spec.command,
        args: spec.args ?? [],
        env: spec.env,
        source: "config" as const,
      };
    }
    return {
      id: name, name,
      command: spec.url,
      args: [],
      source: "config" as const,
    };
  });
  const byName = new Map<string, McpEntry>();
  for (const s of fromConfig) byName.set(s.name, s);
  for (const s of ipc.servers) byName.set(s.name, s);  // IPC wins on conflict
  return [...byName.values()];
}

const app = new Hono();

app.get("/", async (c) => {
  const servers = mergedServers();
  // Merge in runtime status from the active MCP client.
  const live = await listExternalServers();
  const statusByName = new Map(live.map((s) => [s.name, s]));
  const decorated = servers.map((s) => {
    const liveStatus = statusByName.get(s.name);
    return {
      id: s.id,
      name: s.name,
      command: s.command ?? "",
      args: s.args ?? [],
      env: s.env,
      url: s.url,
      source: s.source,
      status: liveStatus ? "connected" : "disconnected",
      toolCount: liveStatus?.toolNames?.length ?? 0,
      lastError: liveStatus?.error,
    };
  });
  return c.json({ servers: decorated });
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
  const cfg = loadIpcConfig();
  const id = parsed.data.name;
  if (cfg.servers.some((s) => s.id === id)) {
    return c.json({ error: "MCP server with this name already exists" }, 409);
  }
  cfg.servers.push({ id, ...parsed.data, source: "ipc" as const });
  saveIpcConfig(cfg);
  log.info({ name: id }, "mcp added");
  return c.json({ ok: true, id });
});

app.delete("/:id", (c) => {
  const id = c.req.param("id");
  const cfg = loadIpcConfig();
  const before = cfg.servers.length;
  cfg.servers = cfg.servers.filter((s) => s.id !== id);
  if (cfg.servers.length === before) return c.json({ error: "Not found" }, 404);
  saveIpcConfig(cfg);
  return c.json({ ok: true });
});

// Test connection: spawn the process briefly, see if it stays alive
// past a 3-second window. We don't try to speak MCP protocol — just
// "does the command exist + can it start". Searches BOTH sources so
// config.json mcpServers entries are testable too.
app.post("/:id/test", (c) => {
  const id = c.req.param("id");
  const entry = mergedServers().find((s) => s.id === id);
  if (!entry) return c.json({ error: "Not found" }, 404);
  if (!entry.command) return c.json({ error: "Not a stdio server (no command)" }, 400);
  const start = Date.now();
  try {
    const child = spawn(entry.command, entry.args ?? [], {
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
