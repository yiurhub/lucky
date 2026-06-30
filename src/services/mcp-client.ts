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
import { syncExternalTools } from "@/agents/tools.js";
import { loadConfig, getLuckyDir } from "@/config/index.js";
import type { McpServerSpec } from "@/config/schemas.js";
import { existsSync, readFileSync, writeFileSync, renameSync } from "fs";
import { join } from "path";
import logger from "@/utils/logger.js";

const log = logger("mcp-client");

// Live clients backing the agent's external tools — keyed by server name so a
// targeted disconnect (server removed in the UI) can close just that one
// without touching the others. Probed-only clients (CLI `mcp list`) are closed
// right away and never land here.
const clients = new Map<string, MultiServerMCPClient>();
// The connected MCP tools — the single source of truth for what the agent can
// call right now. Populated at startup by loadExternalMcpTools and kept in
// lock-step by connectServer/disconnectServer. After any change the agent
// reconciles its `tools` array against this pool (syncExternalTools), so a
// freshly-added server is callable on the NEXT turn without recompiling the
// graph — callModel re-binds tools every turn from that live array.
const toolPool = new Map<string, StructuredTool>();

// Per-server status cache. Updated by every probe attempt so the
// settings UI can read state synchronously without re-connecting.
const statusCache = new Map<string, { status: "connected" | "error"; toolNames: string[]; error?: string }>();

// Bound a single server's connect+tool-listing so a hung stdio child can't
// block agent startup indefinitely. Generous because a stdio server whose
// command is `npx -y @scope/pkg` spends its first connect downloading the
// package before the JSON-RPC handshake — 15s killed those legit installs.
const CONNECT_TIMEOUT_MS = 30_000;

/** On Windows a bare command like `npx` is a `.cmd` shim that child_process
 *  cannot resolve with `shell:false` (the MCP SDK spawns stdio servers exactly
 *  that way → `spawn npx ENOENT`). Wrap bare PATH-resolved names in
 *  `cmd /d /s /c` so PATHEXT resolution kicks in. Commands with a path
 *  separator or a file extension (a real .exe / script / absolute path) are
 *  left untouched. Shared by the live connect and the test-probe spawn. */
export function winResolveCommand(command: string, args: string[]): { command: string; args: string[] } {
  if (process.platform === "win32" && command && !/[\\/]/.test(command) && !/\.[A-Za-z0-9]+$/.test(command)) {
    return { command: "cmd", args: ["/d", "/s", "/c", command, ...args] };
  }
  return { command, args };
}

/** Translate a config spec into an mcp-adapters Connection.
 *  Field names follow Claude Code's .mcp.json: stdio is inferred from
 *  `command`; http/sse carry `type`. */
function buildConnection(spec: McpServerSpec): Connection {
  if ("command" in spec) {
    const { command, args } = winResolveCommand(spec.command, spec.args ?? []);
    // Default `stderr: "pipe"` for stdio MCPs — the SDK's default is
    // "inherit", which means a child process's stderr prints DIRECTLY
    // to lucky's terminal. The user-visible symptom: any third-party
    // MCP server that crashes or is cancelled on shutdown (e.g.
    // pyautogui-mcp printing a KeyboardInterrupt traceback when its
    // anyio.run is cancelled during cleanupMcpClients) leaks its
    // teardown noise into the user's session. Piping it diverts the
    // data into the SDK's PassThrough (which is closed and GC'd on
    // child exit), so the traceback never reaches the parent tty.
    // Buffer is ~64KB — comfortably holds any reasonable teardown
    // log line; a misbehaving long-running server would block on
    // write after that, but in practice MCP servers don't spew to
    // stderr mid-session.
    return { command, args, stderr: "pipe", ...(spec.env ? { env: spec.env } : {}) };
  }
  return { url: spec.url, type: spec.type ?? "http", ...(spec.headers ? { headers: spec.headers } : {}) };
}

function transportOf(spec: McpServerSpec): string {
  return "command" in spec ? "stdio" : (spec.type ?? "http");
}

// Shape of ~/.lucky/mcp.json — same pattern as skills.json: a top-level
// `disabled` list (server IDs, not names) plus the server entries. Keyed
// by id so name collisions and PUT-renames don't desync the toggle state.
interface McpFile { servers?: IpcMcpEntry[]; disabled?: string[] }
// Shape of an entry in `servers[]`. `id` is the stable unique key set
// by the route on POST and preserved by PUT. `name` is the display
// label only — the disabled list tracks `id`, not `name`.
interface IpcMcpEntry {
  id: string;
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  type?: "http" | "sse";
}

/** Read mcp.json + migrate any legacy per-entry `enabled: false` into
 *  the top-level `disabled` list. Returns the (possibly migrated) file
 *  shape. Migration runs once and is atomic; legacy entries get their
 *  `enabled` field stripped on the next write. */
function readMcpFile(): McpFile {
  const file = join(getLuckyDir(), "mcp.json");
  if (!existsSync(file)) return {};
  let raw: { servers?: Array<Record<string, unknown>>; disabled?: string[] };
  try { raw = JSON.parse(readFileSync(file, "utf-8")); }
  catch { return {}; }
  // Migration: any entry carrying a legacy per-entry `enabled` field
  // (true OR false) gets it stripped — the new design tracks disabled
  // state at the file level via the top-level `disabled` list, so the
  // per-entry field is redundant. Entries with `enabled: false` are
  // also added to the `disabled` list (keyed by id, fallback to name
  // for very old files without id). Runs once on first read; the file
  // is rewritten atomically and converges on the clean shape.
  const hasLegacy = (raw.servers ?? []).some((s) => "enabled" in s);
  if (!hasLegacy) {
    return { ...raw, servers: (raw.servers ?? []) as unknown as IpcMcpEntry[], disabled: raw.disabled ?? [] };
  }
  const legacyDisabled = (raw.servers ?? [])
    .filter((s) => s.enabled === false)
    .map((s) => (typeof s.id === "string" ? s.id : (s.name as string | undefined)))
    .filter(Boolean) as string[];
  const disabled = Array.from(new Set([...(raw.disabled ?? []), ...legacyDisabled]));
  const servers = (raw.servers ?? []).map(({ enabled: _e, ...rest }) => rest) as unknown as IpcMcpEntry[];
  const migrated: McpFile = { ...raw, servers, disabled };
  try {
    const tmp = file + ".tmp";
    writeFileSync(tmp, JSON.stringify(migrated, null, 2));
    renameSync(tmp, file);
  } catch { /* migration is best-effort; the in-memory shape is correct */ }
  return migrated;
}

/** The full set of MCP servers the agent should load: config.json `mcpServers`
 *  (seed / agent-runtime defaults) MERGED with ~/.lucky/mcp.json (the store the
 *  settings window edits via the mcp route). The two MUST be read together —
 *  otherwise a server added in the UI is listed but never connected/loaded,
 *  which is exactly the "backend doesn't manage it" symptom. mcp.json wins on
 *  name conflict (it's the user's most recent intent), matching the route. */
function loadManagedServers(): Record<string, McpServerSpec> {
  const merged: Record<string, McpServerSpec> = {};
  for (const [name, spec] of Object.entries(loadConfig().mcpServers ?? {})) merged[name] = spec;
  const file = readMcpFile();
  const disabled = new Set(file.disabled ?? []);
  for (const s of file.servers ?? []) {
    if (!s.name) continue;
    // Disabled servers are kept in mcp.json (so the user can re-enable
    // without re-adding) but skipped from the live set — their tools
    // are NOT offered to the agent. Keyed by id so name collisions
    // and PUT-renames don't desync the disabled state.
    if (s.id && disabled.has(s.id)) continue;
    if (s.command) {
      merged[s.name] = { command: s.command, args: s.args ?? [], ...(s.env ? { env: s.env } : {}) };
    } else if (s.url) {
      merged[s.name] = { url: s.url, ...(s.type ? { type: s.type } : {}) };
    }
  }
  return merged;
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
    // Stamp provenance so the Tools route can show which server each tool
    // came from (survives the cross-server dedup — each tool carries its own).
    for (const t of tools) (t as any)._mcpServer = name;
    if (keep) clients.set(name, client); // keep alive for agent tool calls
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
  toolPool.clear();
  const servers = loadManagedServers();
  if (Object.keys(servers).length === 0) {
    log.info("No external MCP servers configured");
    return [];
  }

  const perServer = await Promise.all(
    Object.entries(servers).map(([name, spec]) => probeServer(name, spec, true)),
  );

  // Dedupe by tool name across servers (first wins). Collisions with builtin
  // tool names are resolved in syncExternalTools/registerExternalTools —
  // builtins win.
  for (const tools of perServer) {
    for (const t of tools) if (!toolPool.has(t.name)) toolPool.set(t.name, t);
  }
  return [...toolPool.values()];
}

/** Connect a single server (keep-alive) and merge its tools into the pool.
 *  Called by the mcp add route so a freshly-added server is callable on the
 *  next agent turn without a restart. Never throws — probeServer captures
 *  failures into statusCache and returns [] (read the outcome via
 *  snapshotExternalServers). Returns the tools this server contributed. */
export async function connectServer(name: string, spec: McpServerSpec): Promise<StructuredTool[]> {
  // A re-connect of an already-live name (re-add after edit): close the old
  // client first so we don't leak a dangling stdio child / SSE socket.
  const existing = clients.get(name);
  if (existing) {
    clients.delete(name);
    existing.close().catch(() => {});
    for (const [toolName, t] of toolPool) if ((t as any)._mcpServer === name) toolPool.delete(toolName);
  }
  const tools = await probeServer(name, spec, true);
  for (const t of tools) toolPool.set(t.name, t);
  return tools;
}

/** Close one server's client and drop its tools from the pool. Called by the
 *  mcp remove route so the agent stops offering the tools on the next turn.
 *  Best-effort — a close failure is logged, not thrown. */
export function disconnectServer(name: string): void {
  const client = clients.get(name);
  if (client) {
    clients.delete(name);
    client.close().catch((e) => log.debug({ server: name, err: e?.message }, "MCP client close failed"));
  }
  for (const [toolName, t] of toolPool) {
    if ((t as any)._mcpServer === name) toolPool.delete(toolName);
  }
}

/** Snapshot of every currently-connected MCP tool. The agent reconciles its
 *  `tools` array against this (syncExternalTools) after any add/remove. */
export function getManagedTools(): StructuredTool[] {
  return [...toolPool.values()];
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
  const servers = loadManagedServers();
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
  const servers = loadManagedServers();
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

/** Toggle a server's enabled state in mcp.json and reconcile the
 *  live client. Disabled = add the entry's id to the top-level
 *  `disabled` list + disconnect + drop from toolPool. Enabled =
 *  remove the id from the list + re-add to toolPool (connectServer).
 *  Keyed by id (not name) so name collisions and PUT-renames don't
 *  desync the toggle state. Idempotent. */
export async function setServerEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; error?: string }> {
  const file = join(getLuckyDir(), "mcp.json");
  if (!existsSync(file)) return { ok: false, error: "no mcp.json" };
  let parsed: McpFile;
  try { parsed = JSON.parse(readFileSync(file, "utf-8")); }
  catch (e: any) { return { ok: false, error: `read failed: ${e?.message ?? e}` }; }
  const entry = (parsed.servers ?? []).find((s) => s.id === id);
  if (!entry) return { ok: false, error: "not found" };
  const cur = parsed.disabled ?? [];
  const next = enabled ? cur.filter((n) => n !== id) : cur.includes(id) ? cur : [...cur, id];
  const changed = next.length !== cur.length || next.some((n, i) => n !== cur[i]);
  if (changed) {
    parsed.disabled = next;
    try {
      // Atomic rename — same pattern as config/skill. Avoids leaving
      // mcp.json half-written if the process dies mid-write.
      const tmp = file + ".tmp";
      writeFileSync(tmp, JSON.stringify(parsed, null, 2));
      renameSync(tmp, file);
    } catch (e: any) { return { ok: false, error: `write failed: ${e?.message ?? e}` }; }
  }
  if (!enabled) {
    disconnectServer(id);
  } else {
    const spec: McpServerSpec = entry.command
      ? { command: entry.command, args: entry.args ?? [], ...(entry.env ? { env: entry.env } : {}) }
      : { url: entry.url!, ...(entry.type ? { type: entry.type } : {}) };
    await connectServer(id, spec);
  }
  syncExternalTools(getManagedTools());
  return { ok: true };
}

/** Synchronous fire-and-forget close — used by the global signal handlers
 *  below. Idempotent (a second signal during shutdown is a no-op), the
 *  promise rejection is swallowed, and the synchronous close() is wrapped
 *  so a transport tearing down mid-exit can't throw out of a signal
 *  handler (which Node surfaces as an unhandled error during shutdown). */
let cleanedUp = false;
function cleanup(): void {
  if (cleanedUp) return;
  cleanedUp = true;
  const live = [...clients.values()];
  clients.clear();
  toolPool.clear();
  for (const c of live) { try { c.close().catch(() => {}); } catch { /* already torn down */ } }
}

process.on("beforeExit", cleanup);
process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
process.on("SIGHUP", cleanup);

/** Graceful async close — `await`-ed by the HTTP server's SIGINT handler
 *  before it calls `process.exit(0)`. Closes every live stdio MCP
 *  connection the same way `cleanup()` does, but actually awaits the
 *  2s × 2 SIGTERM → SIGKILL window the underlying SDK runs (see
 *  `StdioClientTransport.close` in @modelcontextprotocol/sdk). Without
 *  this the parent process exits mid-close and the stdio children get
 *  TerminateProcess'd with no chance to send their own clean
 *  shutdown messages — which is why the user kept seeing raw
 *  `KeyboardInterrupt` tracebacks from third-party MCP servers on
 *  Ctrl+C. Best-effort: a single client close() rejection is logged
 *  but doesn't fail the whole shutdown. */
export async function cleanupMcpClients(): Promise<void> {
  if (cleanedUp) return;
  cleanedUp = true;
  const live = [...clients.values()];
  clients.clear();
  toolPool.clear();
  await Promise.all(
    live.map(async (c) => {
      try { await c.close(); } catch (e: any) {
        log.debug({ err: e?.message ?? String(e) }, "MCP client close failed (graceful)");
      }
    }),
  );
}
