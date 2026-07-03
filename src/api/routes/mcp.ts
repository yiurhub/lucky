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
import { listExternalServers, snapshotExternalServers, connectServer, disconnectServer, setServerEnabled, winResolveCommand, readMcpFile, invalidateMcpFileCache } from "@/services/mcp-client.js";
import * as registry from "@/services/registry.js";
import { loadConfig } from "@/config/index.js";
import type { McpServerSpec } from "@/config/schemas.js";
import { join } from "path";
import { writeFileSync, existsSync, mkdirSync } from "fs";
import { spawn } from "child_process";
import { getLuckyDir } from "@/config/index.js";
import { bus, dispatch, EVENTS } from "@/services/events.js";
import logger from "@/utils/logger.js";

const log = logger("mcp-route");

interface McpEntry {
  id: string;
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  /** HTTP/SSE transport tag (only meaningful when `url` is set). */
  type?: "http" | "sse";
  /** Source — `ipc` = mcp.json (managed by this route),
   *  `config` = config.json's mcpServers block (agent runtime). */
  source: "ipc" | "config";
}

const MCP_FILE = join(getLuckyDir(), "mcp.json");

function loadIpcConfig(): { servers: McpEntry[]; disabled: string[] } {
  const file = readMcpFile();
  return {
    servers: (file.servers ?? []).map((s) => ({ ...s, source: "ipc" as const })),
    disabled: Array.isArray(file.disabled) ? file.disabled : [],
  };
}

function saveIpcConfig(cfg: { servers: McpEntry[]; disabled: string[] }): void {
  const dir = getLuckyDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // Strip the `source` discriminator — it's an API-only tag.
  writeFileSync(MCP_FILE, JSON.stringify({
    servers: cfg.servers.map(({ source, ...rest }) => rest),
    disabled: cfg.disabled,
  }, null, 2));
  invalidateMcpFileCache();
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

/** Disabled server names from the IPC-managed file. Used to annotate
 *  mergedServers with the `enabled` flag for the UI. Same source of
 *  truth as `loadManagedServers` in mcp-client.ts (both read the
 *  same top-level `disabled` list). */
function disabledSet(): Set<string> {
  return new Set(loadIpcConfig().disabled);
}

const app = new Hono();

app.get("/", (c) => {
  // Hot path — return the static merged config + last-known live
  // status from the in-memory cache. The settings window calls this
  // on every paint, so re-running a 15s handshake per server on
  // every refresh is the wrong default. Use `?refresh=1` to force
  // a re-probe (the panel calls it once on first mount + once
  // after a create/delete).
  const url = new URL(c.req.url);
  const forceRefresh = url.searchParams.get("refresh") === "1";
  return c.json({ servers: buildServerList(forceRefresh) });
});

app.get("/refresh", async (c) => {
  // Re-probe every server; slow. Use sparingly.
  await listExternalServers();
  return c.json({ servers: buildServerList(false) });
});

/** Search enabled MCP registries (official registry + any custom). Each hit
 *  carries a resolved `spec` (remote url or stdio command) so the frontend can
 *  install it with one tap via the existing POST / (add) — no separate install
 *  endpoint. First search against the official registry fetches a bounded page
 *  set and caches it for the process; subsequent searches are instant. */
app.get("/search", async (c) => {
  const q = c.req.query("q") ?? "";
  if (q.trim().length < 2) return c.json({ results: [] });
  const { results, errors } = await registry.search("mcp", q);
  return c.json({ results, error: errors.length ? errors.join("; ") : undefined });
});

/** Effective MCP sources, for display + the manage-sources UI. */
app.get("/sources", (c) => {
  return c.json({ sources: registry.effectiveSources("mcp") });
});

function buildServerList(refresh: boolean): unknown[] {
  const servers = mergedServers();
  const live = refresh ? null : snapshotExternalServers();
  const statusById = new Map((live ?? []).map((s) => [s.id, s]));
  // Disabled state comes from the top-level `disabled` list in mcp.json
  // (same source of truth as the mcp-client `loadManagedServers` filter).
  const disabled = disabledSet();
  return servers.map((s) => {
    const cached = statusById.get(s.id);
    return {
      id: s.id,
      name: s.name,
      command: s.command ?? "",
      args: s.args ?? [],
      env: s.env,
      url: s.url,
      source: s.source,
      transport: cached?.transport ?? "stdio",
      status: cached
        ? cached.neverProbed
          ? "idle"
          : cached.error
            ? "error"
            : "connected"
        : "idle",
      toolCount: cached?.toolNames?.length ?? 0,
      lastError: cached?.error,
      // Disabled list is keyed by id (the stable unique key set by
      // the POST route and preserved by PUT), not by name. Default
      // true for entries not in the list (incl. config-sourced seeds
      // which the UI marks read-only).
      enabled: !disabled.has(s.id),
    };
  });
}

// Add accepts either transport: a stdio server (command + args + env) or a
// remote one (url + type). This is what the registry-search one-tap install
// targets — an MCP registry hit resolves to one of these two shapes, so the
// frontend calls add directly without a separate install endpoint.
const StdioAddSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string()).optional(),
});
const HttpAddSchema = z.object({
  name: z.string().min(1),
  url: z.string().url(),
  type: z.enum(["http", "sse"]).optional(),
});
const AddSchema = z.union([StdioAddSchema, HttpAddSchema]);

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

  // Connect immediately + inject into the agent's live tool set so the new
  // server is callable on the next turn (no restart). probeServer never
  // throws — the outcome lands in statusCache; read it back to report
  // connected/error to the UI. The server is saved either way so the user
  // can fix the manifest and retry. The await is what lets the frontend show
  // a real "connecting → connected" instead of an instant phantom success.
  const d = parsed.data;
  const spec: McpServerSpec = "command" in d
    ? { command: d.command, args: d.args ?? [], ...(d.env ? { env: d.env } : {}) }
    : { url: d.url, ...(d.type ? { type: d.type } : {}) };
  const tools = await connectServer(id, spec);
  const live = snapshotExternalServers().find((s) => s.id === id);
  const status = !live || live.neverProbed ? "connecting" : live.error ? "error" : "connected";
  return c.json({
    ok: true,
    id,
    status,
    toolCount: live?.toolNames.length ?? tools.length,
    ...(live?.error ? { error: live.error } : {}),
  });
});

app.delete("/:id", (c) => {
  const id = c.req.param("id");
  const cfg = loadIpcConfig();
  const before = cfg.servers.length;
  cfg.servers = cfg.servers.filter((s) => s.id !== id);
  if (cfg.servers.length === before) return c.json({ error: "Not found" }, 404);
  saveIpcConfig(cfg);
  // Tear down the live connection + drop its tools from the agent's set so
  // the next turn no longer offers them.
  disconnectServer(id);
  return c.json({ ok: true });
});

/** Edit an existing IPC-managed server. Implemented as a remove + add
 *  under the same id so the on-disk shape (one row per server, deduped
 *  by id) stays canonical — the only way a row's identity changes is if
 *  the caller renames, which is a real user intent. Config-sourced
 *  entries (`source: "config"`) are read-only; the renderer blocks
 *  the edit affordance for them but the route enforces it too.
 *
 *  AMEND also pulls the id out of the top-level `disabled` list when
 *  present: editing a manifest is a deliberate act that implies the
 *  server should be live. Toggle remains the explicit way to disable. */
const UpdateSchema = z.union([StdioAddSchema, HttpAddSchema]);
app.put("/:id", async (c) => {
  const id = c.req.param("id");
  const cfg = loadIpcConfig();
  const idx = cfg.servers.findIndex((s) => s.id === id);
  if (idx < 0) return c.json({ error: "Not found" }, 404);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = UpdateSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  // Tear down the old server first (id may be the same; if it's been
  // renamed, the old connection still needs to die under its old name).
  disconnectServer(id);
  cfg.servers.splice(idx, 1, { id, ...parsed.data, source: "ipc" as const });
  // AMEND = bring the server back to life. A disabled entry that the
  // user is actively editing is one they want active — `connectServer`
  // below already wires the live tool pool, so persist that intent by
  // pulling the id out of the top-level `disabled` list before saving.
  // Toggle stays the explicit way to disable.
  if ((cfg.disabled ?? []).includes(id)) {
    cfg.disabled = (cfg.disabled ?? []).filter((n) => n !== id);
  }
  saveIpcConfig(cfg);
  const d = parsed.data;
  const spec: McpServerSpec = "command" in d
    ? { command: d.command, args: d.args ?? [], ...(d.env ? { env: d.env } : {}) }
    : { url: d.url, ...(d.type ? { type: d.type } : {}) };
  const tools = await connectServer(id, spec);
  const live = snapshotExternalServers().find((s) => s.id === id);
  const status = !live || live.neverProbed ? "connecting" : live.error ? "error" : "connected";
  log.info({ name: id }, "mcp updated");
  return c.json({
    ok: true,
    id,
    status,
    toolCount: live?.toolNames.length ?? tools.length,
    ...(live?.error ? { error: live.error } : {}),
  });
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
    // Same Windows shim as the live connect — a bare `npx` would ENOENT here
    // too, making every registry server look "unreachable".
    const { command, args } = winResolveCommand(entry.command, entry.args ?? []);
    const child = spawn(command, args, {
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

const McpToggleSchema = z.object({
  enabled: z.boolean(),
});

app.post("/:id/toggle", async (c) => {
  const id = c.req.param("id");
  const entry = mergedServers().find((s) => s.id === id);
  if (!entry) return c.json({ error: "Not found" }, 404);
  // Config-sourced seeds live in config.json — toggling them is
  // out of scope (the user edits config.json directly). The UI
  // hides the affordance; the route enforces it.
  if (entry.source === "config") return c.json({ error: "Config-sourced servers are read-only" }, 403);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = McpToggleSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const r = await setServerEnabled(id, parsed.data.enabled);
  if (!r.ok) return c.json({ error: r.error ?? "Toggle failed" }, 400);
  log.info({ id, enabled: parsed.data.enabled }, "mcp toggled");
  dispatch(EVENTS.MCP_ENABLED_CHANGED, { id, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});

export default app;
