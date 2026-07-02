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
// Identity model: every live map (clients / toolPool ownership / statusCache)
// is keyed by the server's stable `id` — NEVER its display `name`. `id` is
// configKey for config-sourced seeds, entry.id for mcp.json rows; `name` is
// the label only (stamped on tools so the Tools route can show provenance).
// Keying by id means a PUT-rename (name changes, id stays) disconnects and
// reconnects the right client instead of orphaning the old one and leaving
// its tools dangling — the latent "disabled MCP's tools not removed" bug.
//
// A name → status map is kept in lock-step with every connect attempt, so
// the settings window can read the current state (connected / error /
// tool count) without re-running the handshake on every paint.

import { MultiServerMCPClient, type Connection } from "@langchain/mcp-adapters";
import type { StructuredTool } from "@langchain/core/tools";
import { syncExternalTools } from "@/agents/tools.js";
import { loadConfig, getLuckyDir } from "@/config/index.js";
import { invalidate as invalidateCache } from "@/services/cache.js";
import type { McpServerSpec } from "@/config/schemas.js";
import { existsSync, readFileSync, writeFileSync, renameSync, statSync } from "fs";
import { join } from "path";
import logger, { onceProcessOn, type PhaseReporter } from "@/utils/logger.js";

const log = logger("mcp-client");

// Live clients backing the agent's external tools — keyed by server ID so a
// targeted disconnect (server removed/disabled in the UI) can close just that
// one without touching the others. Probed-only clients (CLI `mcp list`) are
// closed right away and never land here.
const clients = new Map<string, MultiServerMCPClient>();
// The connected MCP tools — the single source of truth for what the agent can
// call right now. Populated at startup by loadExternalMcpTools and kept in
// lock-step by connectServer/disconnectServer. After any change the agent
// reconciles its `tools` array against this pool (syncExternalTools), so a
// freshly-added server is callable on the NEXT turn without recompiling the
// graph — callModel re-binds tools every turn from that live array.
const toolPool = new Map<string, StructuredTool>();

// Per-server status cache, keyed by id. Updated by every probe attempt so the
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

// A server resolved from the merged config.json + mcp.json, keyed by stable
// `id`. `id` is configKey for config-sourced seeds, entry.id for mcp.json
// rows; `name` is display only.
interface ManagedServer {
  id: string;
  name: string;
  spec: McpServerSpec;
  source: "config" | "ipc";
}

// mtime cache for mcp.json — the settings window paints GET /mcp on every
// tick and both the route and this module read the file; without a cache
// that's 2+ readFileSync + JSON.parse per paint. Invalidated by mtime, and
// explicitly by invalidateMcpFileCache() after the route writes the file
// (Windows mtime resolution can otherwise miss a rapid write-then-read).
let mcpFileCache: { data: McpFile; mtime: number } | null = null;

/** Drop the mcp.json cache. Call after any direct write (the route's
 *  saveIpcConfig) so the next read sees the new shape immediately. */
export function invalidateMcpFileCache(): void {
  mcpFileCache = null;
}

/** Read mcp.json (cached by mtime) + migrate any legacy per-entry `enabled:
 *  false` into the top-level `disabled` list. Returns the (possibly migrated)
 *  file shape. Migration runs once and is atomic; legacy entries get their
 *  `enabled` field stripped on the next write. */
export function readMcpFile(): McpFile {
  const file = join(getLuckyDir(), "mcp.json");
  let mtime = 0;
  try { mtime = statSync(file).mtimeMs; } catch { mcpFileCache = null; return {}; }
  if (mcpFileCache && mtime === mcpFileCache.mtime) return mcpFileCache.data;

  let raw: { servers?: Array<Record<string, unknown>>; disabled?: string[] };
  try { raw = JSON.parse(readFileSync(file, "utf-8")); }
  catch { mcpFileCache = null; return {}; }
  // Migration: any entry carrying a legacy per-entry `enabled` field
  // (true OR false) gets it stripped — the new design tracks disabled
  // state at the file level via the top-level `disabled` list, so the
  // per-entry field is redundant. Entries with `enabled: false` are
  // also added to the `disabled` list (keyed by id, fallback to name
  // for very old files without id). Runs once on first read; the file
  // is rewritten atomically and converges on the clean shape.
  const hasLegacy = (raw.servers ?? []).some((s) => "enabled" in s);
  let data: McpFile;
  if (!hasLegacy) {
    data = { ...raw, servers: (raw.servers ?? []) as unknown as IpcMcpEntry[], disabled: raw.disabled ?? [] };
  } else {
    const legacyDisabled = (raw.servers ?? [])
      .filter((s) => s.enabled === false)
      .map((s) => (typeof s.id === "string" ? s.id : (s.name as string | undefined)))
      .filter(Boolean) as string[];
    const disabled = Array.from(new Set([...(raw.disabled ?? []), ...legacyDisabled]));
    const servers = (raw.servers ?? []).map(({ enabled: _e, ...rest }) => rest) as unknown as IpcMcpEntry[];
    data = { ...raw, servers, disabled };
    try {
      const tmp = file + ".tmp";
      writeFileSync(tmp, JSON.stringify(data, null, 2));
      renameSync(tmp, file);
    } catch { /* migration is best-effort; the in-memory shape is correct */ }
    // Migration rewrote the file — re-stat so the cached mtime matches disk.
    try { mtime = statSync(file).mtimeMs; } catch {}
  }
  mcpFileCache = { data, mtime };
  return data;
}

/** The full set of MCP servers the agent should load: config.json `mcpServers`
 *  (seed / agent-runtime defaults) MERGED with ~/.lucky/mcp.json (the store the
 *  settings window edits via the mcp route). The two MUST be read together —
 *  otherwise a server added in the UI is listed but never connected/loaded,
 *  which is exactly the "backend doesn't manage it" symptom. IPC wins on name
 *  conflict (it's the user's most recent intent); the result is keyed by the
 *  winning entry's stable `id`. Disabled IPC entries (id in the top-level
 *  `disabled` list) are kept on disk for re-enable but skipped from the live
 *  set — their tools are NOT offered to the agent. Config-sourced seeds are
 *  never disableable (read-only) so the disabled filter never applies to them. */
function loadManagedServers(): Map<string, ManagedServer> {
  // Dedup by name (IPC wins) in a temporary map, then re-key by id.
  const byName = new Map<string, ManagedServer>();
  for (const [name, spec] of Object.entries(loadConfig().mcpServers ?? {})) {
    byName.set(name, { id: name, name, spec, source: "config" });
  }
  const file = readMcpFile();
  const disabled = new Set(file.disabled ?? []);
  for (const s of file.servers ?? []) {
    if (!s.name) continue;
    if (s.id && disabled.has(s.id)) continue;
    const id = s.id ?? s.name;
    const spec: McpServerSpec = s.command
      ? { command: s.command, args: s.args ?? [], ...(s.env ? { env: s.env } : {}) }
      : { url: s.url!, ...(s.type ? { type: s.type } : {}) };
    byName.set(s.name, { id, name: s.name, spec, source: "ipc" });
  }
  const byId = new Map<string, ManagedServer>();
  for (const m of byName.values()) byId.set(m.id, m);
  return byId;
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
 *  logged and returned as an empty array so the caller can continue.
 *  Keys the client + statusCache by `id`; stamps each tool with both the
 *  owning id (for pool filtering through renames) and the display name
 *  (for the Tools route's "which server" grouping). */
async function probeServer(srv: ManagedServer, keep: boolean): Promise<StructuredTool[]> {
  const transport = transportOf(srv.spec);
  try {
    const client = new MultiServerMCPClient({ [srv.name]: buildConnection(srv.spec) });
    // getTools() auto-connects (lazy initializeConnections).
    const tools = await withTimeout(client.getTools(), CONNECT_TIMEOUT_MS, `MCP server "${srv.name}"`);
    for (const t of tools) { (t as any)._mcpServer = srv.name; (t as any)._mcpServerId = srv.id; }
    if (keep) clients.set(srv.id, client); // keep alive for agent tool calls
    else await client.close().catch(() => {});
    log.info({ server: srv.name, transport, count: tools.length }, "MCP server connected");
    statusCache.set(srv.id, { status: "connected", toolNames: tools.map((t) => t.name) });
    return tools;
  } catch (e: any) {
    log.error({ server: srv.name, transport, err: e?.message ?? String(e) }, "MCP server failed — skipping");
    statusCache.set(srv.id, { status: "error", toolNames: [], error: e?.message ?? String(e) });
    return [];
  }
}

/** Load tools from ALL configured external MCP servers for agent injection.
 *  Called once from initCoreServices() — the caller then reconciles the
 *  agent's `tools` array (registerExternalTools / syncExternalTools).
 *  Returns [] when nothing is configured and never throws — a broken/missing
 *  MCP setup must not block the agent.
 *
 *  When `reporter` is supplied (bootstrap path), each server becomes a
 *  sub-row that the user can watch connect in sequence. The probes
 *  still run in parallel internally (so a hung server doesn't hold
 *  up the others); the reporter just marks them as running/ok/fail
 *  as their outcomes land. */
export async function loadExternalMcpTools(reporter?: PhaseReporter): Promise<StructuredTool[]> {
  toolPool.clear();
  const servers = loadManagedServers();
  if (servers.size === 0) {
    log.info("No external MCP servers configured");
    return [];
  }

  // One sub-row per server up front so the user sees the full list
  // immediately (better than rows appearing one-by-one mid-startup).
  const ids = new Map<string, number>();
  if (reporter) {
    for (const srv of servers.values()) {
      ids.set(srv.id, reporter(srv.name, transportOf(srv.spec)));
    }
  }
  const all = [...servers.values()];
  const perServer = await Promise.all(
    all.map(async (srv) => {
      const tools = await probeServer(srv, true);
      const id = ids.get(srv.id);
      if (id !== undefined && reporter) {
        const status = statusCache.get(srv.id);
        if (status?.status === "connected") reporter.ok(id, `${tools.length} tool(s)`);
        else if (status?.status === "error") reporter.fail(id, status.error);
      }
      return tools;
    }),
  );

  // Dedupe by tool name across servers (first wins). Collisions with builtin
  // tool names are resolved in syncExternalTools/registerExternalTools —
  // builtins win.
  for (const tools of perServer) {
    for (const t of tools) if (!toolPool.has(t.name)) toolPool.set(t.name, t);
  }
  // Summary lands in the final "ready" tree — "N servers, M tools"
  // (connected-only — failures stay implicit in their red ✗ sub-row).
  if (reporter) {
    const connected = [...statusCache.values()].filter((s) => s.status === "connected").length;
    const total = [...toolPool.values()].length;
    if (connected > 0) reporter.summary(`${connected} server${connected === 1 ? "" : "s"}, ${total} tool${total === 1 ? "" : "s"}`);
  }
  return [...toolPool.values()];
}

/** Resolve the display name for a server id (best-effort — falls back to the
 *  id). Used by connect/disconnect so logs + the MultiServerMCPClient label
 *  stay human-readable after a rename. */
function nameOf(id: string): string {
  return loadManagedServers().get(id)?.name ?? id;
}

/** Connect a single server (keep-alive) and merge its tools into the pool,
 *  then reconcile the agent's live `tools` array. Called by the mcp
 *  add/toggle route so a freshly-added (or re-enabled) server is callable on
 *  the next agent turn without a restart. Never throws — probeServer captures
 *  failures into statusCache and returns [] (read the outcome via
 *  snapshotExternalServers). Returns the tools this server contributed. */
export async function connectServer(id: string, spec: McpServerSpec): Promise<StructuredTool[]> {
  // A re-connect of an already-live id (re-add after edit): close the old
  // client first so we don't leak a dangling stdio child / SSE socket. Tools
  // are matched by owning id so a rename (name changed, id stable) still
  // clears the previous set.
  const existing = clients.get(id);
  if (existing) {
    clients.delete(id);
    existing.close().catch(() => {});
    for (const [toolName, t] of toolPool) if ((t as any)._mcpServerId === id) toolPool.delete(toolName);
  }
  const tools = await probeServer({ id, name: nameOf(id), spec, source: "ipc" }, true);
  for (const t of tools) toolPool.set(t.name, t);
  syncExternalTools(getManagedTools());
  // The GET /tools route serves from `tools:list` (mtime-keyed on tools.json,
  // which an MCP toggle never writes). Without this, the renderer's
  // `mcp:enabled-changed` refetch returns the stale cached list with the
  // disabled server's tools still showing.
  invalidateCache("tools:list");
  return tools;
}

/** Close one server's client and drop its tools from the pool, then reconcile
 *  the agent's live `tools` array. Called by the mcp remove/toggle route so
 *  the agent stops offering the tools on the next turn. Best-effort — a close
 *  failure is logged, not thrown. */
export function disconnectServer(id: string): void {
  const client = clients.get(id);
  if (client) {
    clients.delete(id);
    client.close().catch((e) => log.debug({ server: nameOf(id), err: e?.message }, "MCP client close failed"));
  }
  for (const [toolName, t] of toolPool) {
    if ((t as any)._mcpServerId === id) toolPool.delete(toolName);
  }
  statusCache.delete(id);
  syncExternalTools(getManagedTools());
  // Same as connectServer: the renderer refreshes the Tools tab on
  // `mcp:enabled-changed`; the backend cache must drop so the response
  // reflects the now-shrunk tool pool.
  invalidateCache("tools:list");
}

/** Snapshot of every currently-connected MCP tool. The agent reconciles its
 *  `tools` array against this (syncExternalTools) after any add/remove. */
export function getManagedTools(): StructuredTool[] {
  return [...toolPool.values()];
}

export interface McpServerInfo {
  id: string;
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
    [...servers.values()].map(async (srv): Promise<McpServerInfo> => {
      const tools = await probeServer(srv, false);
      return { id: srv.id, name: srv.name, transport: transportOf(srv.spec), toolNames: tools.map((t) => t.name) };
    }),
  );
}

/** Snapshot of every configured server's last-known state, keyed by id. Reads
 *  the in-memory cache populated by `loadExternalMcpTools` — never re-probes.
 *  The settings window calls this on every paint so the hot path must stay
 *  cheap. Servers with no recorded attempt show `toolCount: 0` + no error (the
 *  UI distinguishes "never tried" from "tried and failed" via the badge
 *  variant). */
export function snapshotExternalServers(): Array<McpServerInfo & { neverProbed: boolean }> {
  const servers = loadManagedServers();
  return [...servers.values()].map((srv): McpServerInfo & { neverProbed: boolean } => {
    const cached = statusCache.get(srv.id);
    return {
      id: srv.id,
      name: srv.name,
      transport: transportOf(srv.spec),
      toolNames: cached?.toolNames ?? [],
      ...(cached?.error ? { error: cached.error } : {}),
      neverProbed: !cached,
    };
  });
}

/** Toggle a server's enabled state in mcp.json and reconcile the live client.
 *  Disabled = add the entry's id to the top-level `disabled` list +
 *  disconnect + drop from toolPool. Enabled = remove the id from the list +
 *  re-add to toolPool (connectServer). Keyed by id (not name) so name
 *  collisions and PUT-renames don't desync the toggle state. Idempotent. */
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
      invalidateMcpFileCache();
    } catch (e: any) { return { ok: false, error: `write failed: ${e?.message ?? e}` }; }
  }
  // connectServer/disconnectServer own the syncExternalTools reconciliation,
  // so the live `tools` array reflects the change before this returns.
  if (!enabled) {
    disconnectServer(id);
  } else {
    const spec: McpServerSpec = entry.command
      ? { command: entry.command, args: entry.args ?? [], ...(entry.env ? { env: entry.env } : {}) }
      : { url: entry.url!, ...(entry.type ? { type: entry.type } : {}) };
    await connectServer(id, spec);
  }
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

// Dedupe via onceProcessOn — `lucky serve` reaches this module twice
// (the TUI entry and the `serve` action import it independently), and
// dev mode (tsx --watch) reloads it on every save; raw `process.on`
// here would stack a new listener each pass and trip Node's
// MaxListeners=10 warning.
onceProcessOn("mcp", "beforeExit", cleanup);
onceProcessOn("mcp", "SIGINT", cleanup);
onceProcessOn("mcp", "SIGTERM", cleanup);
onceProcessOn("mcp", "SIGHUP", cleanup);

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
