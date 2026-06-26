// MCP client — lucky connects to user-configured EXTERNAL MCP servers and
// pulls their tools into the agent (Claude Code-style). This is the inverse
// of the deleted builtin FastMCP server: we consume external servers, we do
// not expose our own.
//
// One MultiServerMCPClient is created per configured server so that a single
// bad server (binary that won't spawn, wrong URL, hung handshake) is logged
// and skipped without affecting the others. Clients used by the agent are
// kept alive as a module-level singleton because tool invocations are proxied
// through them for the lifetime of the process.
//
// A name → status map is kept in lock-step with every connect attempt, so
// the settings window can read the current state (connected / error /
// tool count) without re-running the handshake on every paint.

import { MultiServerMCPClient, type Connection } from "@langchain/mcp-adapters";
import type { StructuredTool } from "@langchain/core/tools";
import { loadConfig } from "@/config/index.js";
import type { McpServerSpec } from "@/config/schemas.js";
import logger from "@/utils/logger.js";

const log = logger("mcp-client");

// Live clients backing the agent's external tools — kept alive so tool calls
// resolve after init. Probed-only clients (CLI `mcp list`) are closed right
// away and never land here.
const clients: MultiServerMCPClient[] = [];

// Per-server status cache. Updated by every probe attempt so the
// settings UI can read state synchronously without re-connecting.
const statusCache = new Map<string, { status: "connected" | "error"; toolNames: string[]; error?: string }>();

// Bound a single server's connect+tool-listing so a hung stdio child can't
// block agent startup indefinitely.
const CONNECT_TIMEOUT_MS = 15_000;

/** Translate a config spec into an mcp-adapters Connection.
 *  Field names follow Claude Code's .mcp.json: stdio is inferred from
 *  `command`; http/sse carry `type`. */
function buildConnection(spec: McpServerSpec): Connection {
  if ("command" in spec) {
    return { command: spec.command, args: spec.args ?? [], ...(spec.env ? { env: spec.env } : {}) };
  }
  return { url: spec.url, type: spec.type ?? "http", ...(spec.headers ? { headers: spec.headers } : {}) };
}

function transportOf(spec: McpServerSpec): string {
  return "command" in spec ? "stdio" : (spec.type ?? "http");
}

/** Race a promise against a timeout; rejects with a labelled message on expiry. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Connect one server and return its tools. Never throws — failures are
 *  logged and returned as an empty array so the caller can continue. */
async function probeServer(name: string, spec: McpServerSpec, keep: boolean): Promise<StructuredTool[]> {
  const transport = transportOf(spec);
  try {
    const client = new MultiServerMCPClient({ [name]: buildConnection(spec) });
    // getTools() auto-connects (lazy initializeConnections).
    const tools = await withTimeout(client.getTools(), CONNECT_TIMEOUT_MS, `MCP server "${name}"`);
    if (keep) clients.push(client); // keep alive for agent tool calls
    else await client.close().catch(() => {});
    log.info({ server: name, transport, count: tools.length }, "MCP server connected");
    statusCache.set(name, { status: "connected", toolNames: tools.map((t) => t.name) });
    return tools;
  } catch (e: any) {
    log.error({ server: name, transport, err: e?.message ?? String(e) }, "MCP server failed — skipping");
    statusCache.set(name, { status: "error", toolNames: [], error: e?.message ?? String(e) });
    return [];
  }
}

/** Load tools from ALL configured external MCP servers for agent injection.
 *  Called once from initCoreServices() BEFORE initAgent() compiles the graph.
 *  Returns [] when nothing is configured and never throws — a broken/missing
 *  MCP setup must not block the agent. */
export async function loadExternalMcpTools(): Promise<StructuredTool[]> {
  const servers = loadConfig().mcpServers;
  if (!servers || Object.keys(servers).length === 0) {
    log.info("No external MCP servers configured");
    return [];
  }

  const perServer = await Promise.all(
    Object.entries(servers).map(([name, spec]) => probeServer(name, spec, true)),
  );

  // Dedupe by tool name across servers (first wins). Collisions with builtin
  // tool names are resolved in registerExternalTools (tools.ts) — builtins win.
  const byName = new Map<string, StructuredTool>();
  for (const tools of perServer) {
    for (const t of tools) if (!byName.has(t.name)) byName.set(t.name, t);
  }
  return [...byName.values()];
}

export interface McpServerInfo {
  name: string;
  transport: string;
  toolNames: string[];
  error?: string;
}

/** Best-effort introspection for `lucky mcp list`. Independent of agent init
 *  — each server is probed and closed immediately (nothing kept alive).
 *  Slow path; only the CLI / explicit refresh uses it. */
export async function listExternalServers(): Promise<McpServerInfo[]> {
  const servers = loadConfig().mcpServers ?? {};
  return Promise.all(
    Object.entries(servers).map(async ([name, spec]): Promise<McpServerInfo> => {
      const transport = transportOf(spec);
      const tools = await probeServer(name, spec, false);
      return { name, transport, toolNames: tools.map((t) => t.name) };
    }),
  );
}

/** Snapshot of every configured server's last-known state. Reads the
 *  in-memory cache populated by `loadExternalMcpTools` — never
 *  re-probes. The settings window calls this on every paint so the
 *  hot path must stay cheap. Servers with no recorded attempt show
 *  `toolCount: 0` + no error (the UI distinguishes "never tried" from
 *  "tried and failed" via the badge variant). */
export function snapshotExternalServers(): Array<McpServerInfo & { neverProbed: boolean }> {
  const servers = loadConfig().mcpServers ?? {};
  return Object.entries(servers).map(([name, spec]): McpServerInfo & { neverProbed: boolean } => {
    const transport = transportOf(spec);
    const cached = statusCache.get(name);
    return {
      name,
      transport,
      toolNames: cached?.toolNames ?? [],
      ...(cached?.error ? { error: cached.error } : {}),
      neverProbed: !cached,
    };
  });
}

/** Close every live client. Best-effort — rejections must not kill the process
 *  on exit. Mirrors the shutdown-hook pattern in services/cron.ts. */
function cleanup(): void {
  for (const c of clients) {
    c.close().catch((e) => log.debug({ err: e?.message }, "MCP client close failed"));
  }
  clients.length = 0;
}

process.on("beforeExit", cleanup);
process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
process.on("SIGHUP", cleanup);
