// External-MCP config store + dsh ownership bridge. Connection ownership
// lives on the embedded dsh tree: the `@lucky/dsh-mcp` plugin mounts one
// @deepseek-ai/dsh-mcp-client row per configured server and registers its
// tools on ctx.tools (`mcp__<server>__<tool>`), which dsh loops and the
// lucky pool's ctx.tools union both consume. This module owns the config
// surface (~/.lucky/mcp.json + config.json `mcpServers`, the file the
// settings window edits), translates specs into dsh mount configs, and
// mirrors the plugin's per-server state for the read model. OAuth token
// files stay in ~/.lucky/mcp-tokens/ — at mount time a stored token
// becomes the streamable-http Authorization header.
//
// Every live map is keyed by stable `id` (NOT display `name`) so a
// PUT-rename disconnects and reconnects the right server instead of
// orphaning the old row and leaving its tools dangling.

import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { loadConfig, getLuckyDir } from '@/config/index.js';
import { invalidate as invalidateCache } from '@/services/bootstrap/cache.js';
import type { McpServerSpec } from '@/config/schemas.js';
import { pushMcpMount, getLuckyMcp, type LuckyMcpFace } from '@/services/mcp/dsh-bridge.js';
import { probeRemoteMcp } from '@/services/mcp/probe.js';
import logger from '@/utils/logger.js';

const log = logger('mcp-client');

/** Legacy entries from pre-remote-support writers put the endpoint into the
 *  stdio slot — a `command` that IS an http(s) URL is a remote spec, never a
 *  spawnable program. Loaders normalise it before anything spawns. */
export function isHttpUrlCommand(command: string | undefined): boolean {
  return !!command && /^https?:\/\//i.test(command.trim());
}

/** On Windows a bare command like `npx` is a `.cmd` shim that child_process
 *  cannot resolve with `shell:false` (the MCP SDK spawns stdio servers that
 *  way → `spawn npx ENOENT`). Wrap bare PATH-resolved names in
 *  `cmd /d /s /c` so PATHEXT resolution kicks in. */
export function winResolveCommand(command: string, args: string[]): { command: string; args: string[] } {
  if (process.platform === 'win32' && command && !/[\\/]/.test(command) && !/\.[A-Za-z0-9]+$/.test(command)) {
    return { command: 'cmd', args: ['/d', '/s', '/c', command, ...args] };
  }
  return { command, args };
}

/** CC `normalization.ts` parity: `[^a-zA-Z0-9_-]` → `_`, hyphens preserved
 *  (compatible with the `^[a-zA-Z0-9_-]{1,64}$` tool-name charset). */
function sanitizeMcpName(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_');
}

interface McpFile {
  servers?: IpcMcpEntry[];
  disabled?: string[];
}
interface IpcMcpEntry {
  id: string;
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  type?: 'http' | 'sse';
  headers?: Record<string, string>;
  auth?: string;
}

/** A configured server from either source (config.json seed or mcp.json). */
interface ManagedServer {
  id: string;
  name: string;
  spec: McpServerSpec;
  /** Legacy mcp.json extras (not part of the config schema — the settings
   *  window never writes them; kept so a hand-edited entry still works). */
  auth?: string;
  headers?: Record<string, string>;
  source: 'config' | 'ipc';
}

/** Servers awaiting OAuth: mounted only after the flow completes (the model
 *  drives it via the `mcp_auth` tool). No TTL — nothing re-probes a parked
 *  server, so the park is stable until auth or config change clears it. */
const needsAuth = new Map<string, string>(); // id → display name

/** Last lucky-side probe verdict per entry id. The dsh streamable-http row
 *  reports "connected" eagerly (failOnStartupError:false keeps connection
 *  failures inside its internal retry loop — they never reach the snapshot),
 *  so the read model folds this verdict in: a mount that claims connected
 *  while an initialize handshake fails surfaces as an error instead. */
const probeVerdicts = new Map<string, { ok: boolean; error?: string }>();

/** Probe one remote entry (one initialize round-trip with its headers) and
 *  cache the verdict. stdio and needs-auth (oauth park) entries have no
 *  meaningful probe — a stale verdict is cleared instead. */
async function probeEntry(m: ManagedServer): Promise<void> {
  if ('command' in m.spec || m.auth === 'oauth' || m.spec.auth === 'oauth') {
    probeVerdicts.delete(m.id);
    return;
  }
  const r = await probeRemoteMcp(m.spec.url, m.headers ?? m.spec.headers ?? {});
  probeVerdicts.set(m.id, r.ok ? { ok: true } : { ok: false, error: r.error });
}

// mtime cache — the settings window paints GET /mcp on every tick; explicit
// invalidate after the route writes (Windows mtime can miss rapid
// write-then-read).

let mcpFileCache: { data: McpFile; mtime: number } | null = null;

/** Drop the mcp.json cache. Call after any direct write (the route's
 *  saveIpcConfig) so the next read sees the new shape immediately. */
export function invalidateMcpFileCache(): void {
  mcpFileCache = null;
}

/** Read mcp.json (cached by mtime) + migrate legacy per-entry `enabled: false`
 *  into the top-level `disabled` list (id-keyed, atomic rewrite). */
export function readMcpFile(): McpFile {
  const file = join(getLuckyDir(), 'mcp.json');
  let mtime: number;
  try {
    mtime = statSync(file).mtimeMs;
  } catch {
    mcpFileCache = null;
    return {};
  }
  if (mcpFileCache && mtime === mcpFileCache.mtime) return mcpFileCache.data;

  let raw: { servers?: Array<Record<string, unknown>>; disabled?: string[] };
  try {
    raw = JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    mcpFileCache = null;
    return {};
  }
  const hasLegacy = (raw.servers ?? []).some((s) => 'enabled' in s);
  let data: McpFile;
  if (!hasLegacy) {
    data = { ...raw, servers: (raw.servers ?? []) as unknown as IpcMcpEntry[], disabled: raw.disabled ?? [] };
  } else {
    const legacyDisabled = (raw.servers ?? [])
      .filter((s) => s.enabled === false)
      .map((s) => (typeof s.id === 'string' ? s.id : (s.name as string | undefined)))
      .filter(Boolean) as string[];
    const disabled = Array.from(new Set([...(raw.disabled ?? []), ...legacyDisabled]));
    const servers = (raw.servers ?? []).map(({ enabled: _e, ...rest }) => rest) as unknown as IpcMcpEntry[];
    data = { ...raw, servers, disabled };
    try {
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(data, null, 2));
      renameSync(tmp, file);
    } catch {
      /* migration is best-effort; the in-memory shape is correct */
    }
    try {
      mtime = statSync(file).mtimeMs;
    } catch {}
  }
  mcpFileCache = { data, mtime };
  return data;
}

/** Merge config.json `mcpServers` (seed) with ~/.lucky/mcp.json (the store
 *  the settings window edits). IPC wins on name conflict; disabled IPC
 *  entries (id in top-level `disabled`) are kept on disk but skipped from
 *  the live set. Result is keyed by stable `id`. */
function loadManagedServers(): Map<string, ManagedServer> {
  const byName = new Map<string, ManagedServer>();
  for (const [name, spec] of Object.entries(loadConfig().mcpServers ?? {})) {
    byName.set(name, { id: name, name, spec, source: 'config' });
  }
  const file = readMcpFile();
  const disabled = new Set(file.disabled ?? []);
  for (const s of file.servers ?? []) {
    if (!s.name) continue;
    if (s.id && disabled.has(s.id)) continue;
    const id = s.id ?? s.name;
    // Legacy normalisation: `command` holding an http(s) URL is a remote
    // endpoint (adjacent headers/auth fields keep applying).
    const spec: McpServerSpec = isHttpUrlCommand(s.command)
      ? { url: s.command!.trim(), ...(s.type ? { type: s.type } : {}) }
      : s.command
        ? { command: s.command, args: s.args ?? [], ...(s.env ? { env: s.env } : {}) }
        : { url: s.url!, ...(s.type ? { type: s.type } : {}) };
    byName.set(s.name, {
      id,
      name: s.name,
      spec,
      source: 'ipc',
      ...(s.auth ? { auth: s.auth } : {}),
      ...(s.headers ? { headers: s.headers } : {}),
    });
  }
  const byId = new Map<string, ManagedServer>();
  for (const m of byName.values()) byId.set(m.id, m);
  return byId;
}

function transportOf(spec: McpServerSpec): string {
  return 'command' in spec ? 'stdio' : (spec.type ?? 'http');
}

function nameOf(id: string): string {
  return loadManagedServers().get(id)?.name ?? id;
}

/** Race a promise against a timeout — boot never blocks longer than the
 *  legacy connect window did (one 30s cap across all servers, not per
 *  server: dsh rows reconnect in the background anyway). */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Translate one managed server into a dsh mount spec. Servers parked on
 *  OAuth (http spec flagged `auth: oauth` with no stored token) resolve to
 *  null and land in `needsAuth` — the flow runs interactively via mcp_auth.
 *  A stored token becomes the streamable-http Authorization header. */
async function toMountSpec(m: ManagedServer): Promise<Record<string, unknown> | null> {
  const serverName = sanitizeMcpName(m.name).slice(0, 32);
  if (!serverName) {
    log.warn({ server: m.name }, 'server name sanitises to empty — skipped');
    return null;
  }
  const base = { id: m.id, serverName };
  if ('command' in m.spec) {
    const { command, args } = winResolveCommand(m.spec.command, m.spec.args ?? []);
    return { ...base, transport: 'stdio', command, args, env: m.spec.env ?? {} };
  }
  // Headers come from either store: mcp.json entries keep them beside the
  // spec (legacy extras), config.json entries carry them inside the spec.
  const headers = m.headers ?? m.spec.headers;
  if (m.auth === 'oauth' || m.spec.auth === 'oauth') {
    const { readAccessToken } = await import('@/services/mcp/oauth.js');
    const token = await readAccessToken(m.name);
    if (!token) {
      needsAuth.set(m.id, m.name);
      return null;
    }
    needsAuth.delete(m.id);
    return {
      ...base,
      transport: 'streamable-http',
      url: m.spec.url,
      headers: { ...headers, Authorization: `Bearer ${token}` },
    };
  }
  return { ...base, transport: 'streamable-http', url: m.spec.url, headers: headers ?? {} };
}

/** All mountable servers, translated. Never throws — a broken entry is
 *  skipped and surfaces in the read model instead of blocking the pool. */
async function resolveMountSpecs(excludeId?: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const m of loadManagedServers().values()) {
    if (m.id === excludeId) continue;
    const spec = await toMountSpec(m);
    if (spec) out.push(spec);
  }
  return out;
}

/** Push the full live server set to the dsh plugin and wait for the mounts
 *  to settle (bounded — rows reconnect in the background past the cap). */
async function syncAndSettle(timeoutMs: number): Promise<LuckyMcpFace | undefined> {
  const specs = await resolveMountSpecs();
  const svc = await pushMcpMount(specs);
  if (!svc) return undefined;
  try {
    await withTimeout(svc.waitIdle(), timeoutMs, 'mcp pool settle');
  } catch (e: any) {
    log.warn({ err: e?.message }, 'mcp pool settle timed out');
  }
  return svc;
}

function toolCount(svc: LuckyMcpFace | undefined): number {
  return (svc?.snapshot() ?? []).reduce((n, s) => n + s.toolNames.length, 0);
}

/** Boot hook — mount every configured server on the dsh tree and return the
 *  number of tools registered after the initial settle. The QueryEngine
 *  pool picks the tools up per turn via its ctx.tools union (syncDshTools);
 *  dsh loops see them immediately. Returns 0 when nothing is configured or
 *  the host is down (never throws — broken setup must not block the agent). */
export async function loadExternalMcpTools(): Promise<number> {
  const svc = await syncAndSettle(30_000);
  const count = toolCount(svc);
  log.info({ servers: svc?.snapshot().length ?? 0, tools: count }, 'external MCP pool synced');
  return count;
}

/** Reconnect every server from the current config (used by the route's
 *  refresh endpoint and after an OAuth re-auth). Remote entries are
 *  re-probed afterwards so the read model stays truthful (the panel's
 *  first-mount refresh is what turns eager "connected" rows honest). */
export async function refreshMcpServers(): Promise<void> {
  const specs = await resolveMountSpecs();
  const svc = await pushMcpMount(specs, true);
  if (svc) await svc.waitIdle().catch(() => {});
  for (const m of loadManagedServers().values()) {
    if ('command' in m.spec) continue;
    await probeEntry(m);
  }
}

/** Mount one server (post add/edit — the file already holds the entry) and
 *  wait for its initial settle. Remote entries get a real initialize probe:
 *  the dsh row alone reads connected even for dead endpoints, and the add/
 *  amend flow needs a truthful verdict to save vs roll back on. Returns the
 *  registered tool count. */
export async function connectServer(id: string): Promise<number> {
  const svc = await syncAndSettle(30_000);
  const m = loadManagedServers().get(id);
  if (m) await probeEntry(m);
  invalidateCache('tools:list');
  const count = toolCount(svc);
  log.info({ server: nameOf(id), tools: count }, 'server connected');
  return count;
}

/** Drop one server's row (post delete/disable — the file no longer lists
 *  it, so a full reconcile unmounts it). */
export async function disconnectServer(id: string): Promise<void> {
  const specs = await resolveMountSpecs(id);
  const svc = await pushMcpMount(specs);
  if (svc) await svc.waitIdle().catch(() => {});
  needsAuth.delete(id);
  probeVerdicts.delete(id);
  invalidateCache('tools:list');
  log.info({ server: nameOf(id) }, 'server disconnected');
}

export interface McpServerInfo {
  id: string;
  name: string;
  transport: string;
  toolNames: string[];
  error?: string;
}

/** Snapshot of every configured server's last-known state, keyed by id.
 *  Reads the plugin's in-memory cache — never re-probes. Hot path; the
 *  settings window calls this on every paint. */
export async function snapshotExternalServers(): Promise<Array<McpServerInfo & { neverProbed: boolean }>> {
  const svc = await getLuckyMcp();
  const live = new Map((svc?.snapshot() ?? []).map((s) => [s.id, s]));
  return [...loadManagedServers().values()].map((m): McpServerInfo & { neverProbed: boolean } => {
    if (needsAuth.has(m.id)) {
      return {
        id: m.id,
        name: m.name,
        transport: transportOf(m.spec),
        toolNames: [],
        neverProbed: false,
        error: '需要 OAuth 授权',
      };
    }
    const cached = live.get(m.id);
    // Fold the probe verdict over the dsh row's own error — but a row that
    // demonstrably registered tools is alive, so a stale FAIL verdict from
    // an earlier config must not mask it.
    const verdict = probeVerdicts.get(m.id);
    const probeError = verdict && !verdict.ok && !cached?.toolNames.length ? verdict.error : undefined;
    const error = cached?.error ?? probeError;
    return {
      id: m.id,
      name: m.name,
      transport: cached?.transport ?? transportOf(m.spec),
      toolNames: cached?.toolNames ?? [],
      ...(error ? { error } : {}),
      neverProbed: !cached,
    };
  });
}

/** Toggle a server's enabled state in mcp.json and reconcile the dsh rows.
 *  Keyed by id (not name) so collisions and PUT-renames don't desync state.
 *  Idempotent. */
export async function setServerEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; error?: string }> {
  const file = join(getLuckyDir(), 'mcp.json');
  if (!existsSync(file)) return { ok: false, error: 'no mcp.json' };
  let parsed: McpFile;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf-8'));
  } catch (e: any) {
    return { ok: false, error: `read failed: ${e?.message ?? e}` };
  }
  const entry = (parsed.servers ?? []).find((s) => s.id === id);
  if (!entry) return { ok: false, error: 'not found' };
  const cur = parsed.disabled ?? [];
  const next = enabled ? cur.filter((n) => n !== id) : cur.includes(id) ? cur : [...cur, id];
  const changed = next.length !== cur.length || next.some((n, i) => n !== cur[i]);
  if (changed) {
    parsed.disabled = next;
    try {
      // Atomic rename — same pattern as config/skill. Avoids leaving
      // mcp.json half-written if the process dies mid-write.
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(parsed, null, 2));
      renameSync(tmp, file);
      invalidateMcpFileCache();
    } catch (e: any) {
      return { ok: false, error: `write failed: ${e?.message ?? e}` };
    }
  }
  if (!enabled) {
    await disconnectServer(id);
  } else {
    await connectServer(id);
  }
  return { ok: true };
}

/** Interactive OAuth (re)authorization for a server parked in needs-auth —
 *  runs the full flow (browser + callback + token exchange, saving to
 *  ~/.lucky/mcp-tokens/), then re-mounts with the fresh Authorization
 *  header. This is the mcp_auth tool's backend. */
export async function triggerMcpAuth(serverName: string): Promise<{ ok: boolean; error?: string }> {
  const m = [...loadManagedServers().values()].find((s) => s.name === serverName);
  if (!m || 'command' in m.spec) {
    return { ok: false, error: `no OAuth MCP server named "${serverName}"` };
  }
  try {
    const { buildOAuthProvider } = await import('@/services/mcp/oauth.js');
    const provider = await buildOAuthProvider(serverName, m.spec.url);
    await provider.redirectToAuthorization(new URL(m.spec.url));
    needsAuth.delete(m.id);
    await connectServer(m.id);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}

/** MCP servers currently parked in needs-auth (for the mcp_auth tool's
 *  not-found hint). */
export function needsAuthServers(): string[] {
  return [...needsAuth.values()];
}

/** Whether a server id is parked in needs-auth — the designed park state
 *  (OAuth pending), which surfaces as a snapshot error but is NOT a
 *  handshake failure. */
export function isNeedsAuth(id: string): boolean {
  return needsAuth.has(id);
}

/** Graceful async close — the dsh host's own teardown disposes the plugin
 *  rows (each mcp-client instance closes its transport), so there is nothing
 *  left to close on this side. Kept for the HTTP server's SIGINT handler. */
export async function cleanupMcpClients(): Promise<void> {}
