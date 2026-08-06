// Connects to user-configured EXTERNAL MCP servers and pulls their tools into
// the agent. The builtin FastMCP server was deliberately removed. One
// MultiServerMCPClient per server (15s timeout, failures skipped — never block
// the agent). Every live map is keyed by stable `id` (NOT display `name`) so a
// PUT-rename disconnects and reconnects the right client instead of orphaning
// the old one and leaving its tools dangling.

import { MultiServerMCPClient, type Connection } from "@langchain/mcp-adapters";
import type { StructuredTool } from "@langchain/core/tools";
import { syncExternalTools } from "@/agents/core/tool-registry.js";
import { loadConfig, getLuckyDir } from "@/config/index.js";
import { invalidate as invalidateCache } from "@/services/bootstrap/cache.js";
import type { McpServerSpec } from "@/config/schemas.js";
import { existsSync, readFileSync, writeFileSync, renameSync, statSync } from "fs";
import { join } from "path";
import logger, { onceProcessOn } from "@/utils/logger.js";

const log = logger("mcp-client");

const clients = new Map<string, MultiServerMCPClient>();
const toolPool = new Map<string, StructuredTool>();
/** CC `getMcpToolsCommandsAndResources` four-state parity (client.ts:2226):
 *  connected / needs-auth / error (disabled is implied by an absent server).
 *  `needsAuthAt` carries the 15-min TTL — within it, probeServer skips the
 *  reconnect so a server awaiting authorization doesn't burn the timeout on
 *  every turn; the model triggers auth via the `mcp_auth` tool. */
const statusCache = new Map<string, { status: "connected" | "needs-auth" | "error"; toolNames: string[]; error?: string; needsAuthAt?: number }>();
/** CC mcp-needs-auth-cache.json TTL (client.ts:280-287): a 401 server is not
 *  re-probed for this long after the auth failure. */
const NEEDS_AUTH_TTL_MS = 15 * 60_000;

// 15s killed legit `npx -y @scope/pkg` installs (first connect downloads the
// package before the JSON-RPC handshake); 30s is the empirical safe ceiling.
const CONNECT_TIMEOUT_MS = 30_000;

/** On Windows a bare command like `npx` is a `.cmd` shim that child_process
 *  cannot resolve with `shell:false` (the MCP SDK spawns stdio servers that
 *  way → `spawn npx ENOENT`). Wrap bare PATH-resolved names in
 *  `cmd /d /s /c` so PATHEXT resolution kicks in. */
export function winResolveCommand(command: string, args: string[]): { command: string; args: string[] } {
  if (process.platform === "win32" && command && !/[\\/]/.test(command) && !/\.[A-Za-z0-9]+$/.test(command)) {
    return { command: "cmd", args: ["/d", "/s", "/c", command, ...args] };
  }
  return { command, args };
}

/** CC `normalization.ts` parity: `[^a-zA-Z0-9_-]` → `_`, hyphens preserved
 *  (compatible with the `^[a-zA-Z0-9_-]{1,64}$` tool-name charset). The
 *  `-`-vs-`_` choice follows CC (Hermes also converts hyphens; CC is the
 *  CLAUDE.md-priority reference for the runtime surface). */
function sanitizeMcpName(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/** CC `buildMcpToolName` parity (src/services/mcp/client.ts:1768): every MCP
 *  tool is exposed as `mcp__<normalizedServer>__<normalizedTool>`. The prefix
 *  gives cross-server same-name tools distinct identities (CC/Hermes both
 *  namespace) and stops MCP tools colliding with builtins. The tool's original
 *  name + owning server are kept on the tool for permission/display. */
function buildMcpToolName(serverName: string, toolName: string): string {
  return `mcp__${sanitizeMcpName(serverName)}__${sanitizeMcpName(toolName)}`;
}

/** Rename an MCP tool to its fully-qualified name and stamp ownership
 *  metadata (`_mcpServer`/`_mcpServerId`/`_mcpTool` = original name). The
 *  agent's permission rules and tool listing then address it by full name,
 *  CC `mcpInfo` style. */
function qualifyToolName(t: StructuredTool, serverName: string, serverId: string): StructuredTool {
  (t as any)._mcpServer = serverName;
  (t as any)._mcpServerId = serverId;
  (t as any)._mcpTool = t.name;
  Object.defineProperty(t, "name", { value: buildMcpToolName(serverName, t.name), configurable: true });
  return t;
}

/** Translate a config spec into an mcp-adapters Connection (Claude Code's
 *  .mcp.json field names: stdio inferred from `command`; http/sse carry `type`).
 *  For OAuth servers, builds an `authProvider` via the OAuth module. */
async function buildConnection(spec: McpServerSpec, serverName?: string): Promise<Connection> {
  if ("command" in spec) {
    const { command, args } = winResolveCommand(spec.command, spec.args ?? []);
    // Default `stderr: "pipe"` — the SDK's "inherit" leaks a child server's
    // shutdown traceback (e.g. pyautogui-mcp's KeyboardInterrupt on cancel)
    // into the user's terminal. Piping it diverts into the SDK's PassThrough
    // that's closed and GC'd on child exit.
    return { command, args, stderr: "pipe", ...(spec.env ? { env: spec.env } : {}) };
  }
  const base: Connection = { url: spec.url, type: spec.type ?? "http", ...(spec.headers ? { headers: spec.headers } : {}) };
  // OAuth: build an OAuthClientProvider and attach it to the connection.
  if ("auth" in spec && spec.auth === "oauth" && serverName) {
    try {
      const { buildOAuthProvider } = await import("@/services/mcp/oauth.js");
      (base as any).authProvider = await buildOAuthProvider(serverName, spec.url);
      log.info({ server: serverName }, "OAuth provider attached");
    } catch (e: any) {
      log.error({ server: serverName, err: e?.message }, "Failed to build OAuth provider");
    }
  }
  return base;
}

function transportOf(spec: McpServerSpec): string {
  return "command" in spec ? "stdio" : (spec.type ?? "http");
}

interface McpFile { servers?: IpcMcpEntry[]; disabled?: string[] }
interface IpcMcpEntry {
  id: string;
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  type?: "http" | "sse";
}

interface ManagedServer {
  id: string;
  name: string;
  spec: McpServerSpec;
  source: "config" | "ipc" | "plugin";
}

// mtime cache — the settings window paints GET /mcp on every tick; explicit
// invalidate after the route writes (Windows mtime can miss rapid
// write-then-read).
// Plugin-contributed MCP servers: registered by plugin-loader (cap="mcp") at
// load time, dropped on uninstall. Merged into loadManagedServers so the
// existing snapshot/nameOf/list paths cover them with no special-casing.
const pluginServers = new Map<string, { plugin: string; name: string; spec: McpServerSpec }>();

let mcpFileCache: { data: McpFile; mtime: number } | null = null;

/** Drop the mcp.json cache. Call after any direct write (the route's
 *  saveIpcConfig) so the next read sees the new shape immediately. */
export function invalidateMcpFileCache(): void {
  mcpFileCache = null;
}

/** Read mcp.json (cached by mtime) + migrate legacy per-entry `enabled: false`
 *  into the top-level `disabled` list (id-keyed, atomic rewrite). */
export function readMcpFile(): McpFile {
  const file = join(getLuckyDir(), "mcp.json");
  let mtime = 0;
  try { mtime = statSync(file).mtimeMs; } catch { mcpFileCache = null; return {}; }
  if (mcpFileCache && mtime === mcpFileCache.mtime) return mcpFileCache.data;

  let raw: { servers?: Array<Record<string, unknown>>; disabled?: string[] };
  try { raw = JSON.parse(readFileSync(file, "utf-8")); }
  catch { mcpFileCache = null; return {}; }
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
    try { mtime = statSync(file).mtimeMs; } catch {}
  }
  mcpFileCache = { data, mtime };
  return data;
}

/** Merge config.json `mcpServers` (seed / agent-runtime defaults) with
 *  ~/.lucky/mcp.json (the store the settings window edits). IPC wins on name
 *  conflict; disabled IPC entries (id in top-level `disabled`) are kept on disk
 *  but skipped from the live set. Result is keyed by stable `id`. */
function loadManagedServers(): Map<string, ManagedServer> {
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
  // Plugin-contributed servers (registered at plugin-load time). Namespaced
  // id/name so they never collide with user config; source="plugin" marks them
  // as install/uninstall-managed (the settings toggle rejects them).
  for (const [id, ps] of pluginServers) {
    byName.set(ps.name, { id, name: ps.name, spec: ps.spec, source: "plugin" });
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

/** Connect one server and return its tools. Never throws — failures land in
 *  statusCache. Stamps each tool with the owning id (for pool filtering
 *  through renames) and the display name (for the Tools route's grouping). */
async function probeServer(srv: ManagedServer, keep: boolean): Promise<StructuredTool[]> {
  // CC needs-auth TTL parity: a server that 401'd within the last 15 min is
  // not re-probed — the user hasn't finished auth yet, and reconnecting every
  // turn just burns the connect timeout. The model triggers auth via
  // `mcp_auth`; that path clears the TTL and reconnects.
  const prev = statusCache.get(srv.id);
  if (prev?.status === "needs-auth" && prev.needsAuthAt && Date.now() - prev.needsAuthAt < NEEDS_AUTH_TTL_MS) {
    log.debug({ server: srv.name }, "skip — needs-auth within TTL");
    return [];
  }
  const transport = transportOf(srv.spec);
  log.info({ server: srv.name, transport }, "connecting");

  /** Try once; if auth fails but OAuth tokens appeared during the attempt,
   *  retry — the SDK will find the tokens and connect. */
  async function attempt(): Promise<StructuredTool[]> {
    const conn = await buildConnection(srv.spec, srv.name);
    const client = new MultiServerMCPClient({ [srv.name]: conn });
    const tools = await withTimeout(client.getTools(), CONNECT_TIMEOUT_MS, `MCP server "${srv.name}"`);
    for (const t of tools) qualifyToolName(t, srv.name, srv.id);
    if (keep) clients.set(srv.id, client);
    else await client.close().catch(() => {});
    return tools;
  }

  try {
    const tools = await attempt();
    log.info({ server: srv.name, tools: tools.length }, "connected");
    statusCache.set(srv.id, { status: "connected", toolNames: tools.map((t) => t.name) });
    return tools;
  } catch (e: any) {
    const raw = e?.message ?? String(e);
    // If the first attempt triggered OAuth (redirectToAuthorization ran the
    // full flow and saved tokens), retry — the second attempt finds tokens
    // and connects.
    if (/401|unauthorized|invalid_token|oauth/i.test(raw)) {
      try {
        const { hasValidTokens } = await import("@/services/mcp/oauth.js");
        if (await hasValidTokens(srv.name)) {
          log.info({ server: srv.name }, "OAuth tokens found after auth flow — retrying");
          const tools = await attempt();
          log.info({ server: srv.name, tools: tools.length }, "connected (after OAuth)");
          statusCache.set(srv.id, { status: "connected", toolNames: tools.map((t) => t.name) });
          return tools;
        }
      } catch (retryErr: any) {
        log.warn({ server: srv.name, err: retryErr?.message }, "OAuth retry failed");
      }
    }
    const isAuth = /401|unauthorized|invalid_token|oauth/i.test(raw);
    if (isAuth) {
      // CC needs-auth state: park the server for the TTL so the agent loop
      // doesn't re-probe every turn; the model drives auth via `mcp_auth`.
      log.warn({ server: srv.name }, "needs-auth — parked for TTL");
      statusCache.set(srv.id, { status: "needs-auth", toolNames: [], error: "需要 OAuth 授权", needsAuthAt: Date.now() });
      return [];
    }
    const msg = raw;
    log.warn({ server: srv.name, err: raw }, "connect failed");
    statusCache.set(srv.id, { status: "error", toolNames: [], error: msg });
    return [];
  }
}

/** Load tools from ALL configured external MCP servers. Called once from
 *  initCoreServices() — the caller then reconciles the agent's `tools` array.
 *  Returns [] when nothing is configured and never throws (broken/missing
 *  setup must not block the agent). Hermes parity: servers connect silently
 *  in the background; per-server progress goes to the process log, not a UI. */
export async function loadExternalMcpTools(): Promise<StructuredTool[]> {
  // Evict only config/ipc tools — plugin tools are owned by
  // registerPluginMcpServers (concurrent at boot) and must survive this refresh.
  for (const [toolName, t] of toolPool) {
    if (!pluginServers.has((t as any)._mcpServerId)) toolPool.delete(toolName);
  }
  const servers = loadManagedServers();
  if (servers.size === 0) {
    log.info("No external MCP servers configured");
    return [];
  }
  // Plugin servers connect via registerPluginMcpServers at plugin-load time;
  // probing them here too would leak a second client per id.
  const probeable = [...servers.values()].filter((s) => s.source !== "plugin");

  const perServer = await Promise.all(probeable.map((srv) => probeServer(srv, true)));

  // Dedupe by tool name across servers (first wins). Collisions with builtin
  // tool names are resolved in syncExternalTools — builtins win.
  for (const tools of perServer) {
    for (const t of tools) if (!toolPool.has(t.name)) toolPool.set(t.name, t);
  }
  return [...toolPool.values()];
}

/** Resolve the display name for a server id (best-effort — falls back to id). */
function nameOf(id: string): string {
  return loadManagedServers().get(id)?.name ?? id;
}

/** Connect a single server (keep-alive) and merge its tools into the pool,
 *  then reconcile the agent's live `tools` array. Called by the mcp
 *  add/toggle route so a freshly-added server is callable on the next agent
 *  turn without a restart. Never throws — failures land in statusCache. */
export async function connectServer(id: string, spec: McpServerSpec): Promise<StructuredTool[]> {
  // Re-connect of an already-live id (re-add after edit): close the old
  // client first so we don't leak a dangling stdio child / SSE socket.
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
  // which an MCP toggle never writes). Drop it so the renderer's
  // `mcp:enabled-changed` refetch returns the refreshed pool.
  invalidateCache("tools:list");
  return tools;
}

/** Close one server's client and drop its tools from the pool, then reconcile
 *  the agent's live `tools` array. Best-effort — close failure is logged. */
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
  invalidateCache("tools:list");
}

/** Register a plugin's MCP servers (manifest.mcpServers) and connect each.
 *  id = `plugin:<plugin>:<name>`, display name `<plugin>:<name>` (namespaced so
 *  it never collides with user config). Specs live in the registry so
 *  loadManagedServers / nameOf / snapshot cover them; connection reuses
 *  connectServer. Fire-and-forget from loadPlugins — bootstrap doesn't block. */
export async function registerPluginMcpServers(plugin: string, servers: Record<string, McpServerSpec>): Promise<void> {
  const entries: Array<{ id: string; spec: McpServerSpec }> = [];
  for (const [name, spec] of Object.entries(servers)) {
    const id = `plugin:${plugin}:${name}`;
    pluginServers.set(id, { plugin, name: `${plugin}:${name}`, spec });
    entries.push({ id, spec });
  }
  // Specs registered first so nameOf(id) resolves during connect.
  await Promise.all(entries.map(({ id, spec }) => connectServer(id, spec)));
}

/** Disconnect + drop every server contributed by `plugin` (uninstall). */
export function unregisterPluginMcpServers(plugin: string): void {
  for (const id of [...pluginServers.keys()]) {
    if (pluginServers.get(id)?.plugin === plugin) {
      pluginServers.delete(id);
      disconnectServer(id);
    }
  }
}

/** Snapshot of every currently-connected MCP tool. The agent reconciles its
 *  `tools` array against this (syncExternalTools) after any add/remove. */
export function getManagedTools(): StructuredTool[] {
  return [...toolPool.values()];
}

/** CC `createMcpAuthTool` parity — the model calls this to (re)authorize a
 *  server parked in the needs-auth state. Clears the TTL, re-probes (which
 *  runs the OAuth flow via buildConnection's authProvider), and syncs the
 *  fresh tool set. Interactive — opens a browser + waits for the callback. */
export async function triggerMcpAuth(serverName: string): Promise<{ ok: boolean; error?: string }> {
  const servers = loadManagedServers();
  const srv = [...servers.values()].find((s) => s.name === serverName);
  if (!srv) return { ok: false, error: `no MCP server named "${serverName}"` };
  statusCache.delete(srv.id); // clear the needs-auth TTL so probeServer tries
  try {
    const tools = await probeServer(srv, true);
    for (const t of tools) toolPool.set(t.name, t);
    syncExternalTools(getManagedTools());
    invalidateCache("tools:list");
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}

/** MCP servers currently parked in needs-auth (for the mcp_auth tool's
 *  not-found hint). */
export function needsAuthServers(): string[] {
  return [...statusCache.entries()].filter(([, v]) => v.status === "needs-auth").map(([id]) => nameOf(id));
}

export interface McpServerInfo {
  id: string;
  name: string;
  transport: string;
  toolNames: string[];
  error?: string;
}

/** Best-effort introspection for `lucky mcp list`. Each server is probed and
 *  closed immediately (nothing kept alive). Slow path; only the CLI uses it. */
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
 *  the in-memory cache — never re-probes. Hot path; the settings window calls
 *  this on every paint. */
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
 *  Keyed by id (not name) so collisions and PUT-renames don't desync state.
 *  Idempotent. */
export async function setServerEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; error?: string }> {
  if (loadManagedServers().get(id)?.source === "plugin") {
    return { ok: false, error: "plugin-contributed MCP servers are managed by install/uninstall" };
  }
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

let cleanedUp = false;
/** Synchronous fire-and-forget close for signal handlers. Idempotent;
 *  rejection swallowed and the synchronous close() wrapped so a transport
 *  tearing down mid-exit can't throw out of a signal handler. */
function cleanup(): void {
  if (cleanedUp) return;
  cleanedUp = true;
  const live = [...clients.values()];
  clients.clear();
  toolPool.clear();
  for (const c of live) { try { c.close().catch(() => {}); } catch { /* already torn down */ } }
}

// onceProcessOn dedupes listeners — `lucky serve` imports this module twice
// and `tsx --watch` reloads it on every save; raw `process.on` here would
// stack and trip MaxListeners=10.
onceProcessOn("mcp", "beforeExit", cleanup);
onceProcessOn("mcp", "SIGINT", cleanup);
onceProcessOn("mcp", "SIGTERM", cleanup);
onceProcessOn("mcp", "SIGHUP", cleanup);

/** Graceful async close — `await`-ed by the HTTP server's SIGINT handler
 *  before `process.exit(0)`. Without it the parent exits mid-close and
 *  stdio children get TerminateProcess'd with no chance to send clean
 *  shutdown messages (the source of the KeyboardInterrupt tracebacks
 *  third-party MCP servers leak on Ctrl+C). */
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