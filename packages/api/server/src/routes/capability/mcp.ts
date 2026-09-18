// MCP Servers — list / add / remove / test.
//
// Server config is persisted to ~/.lucky/mcp.json by the IPC route;
// the AGENT's runtime MCP servers come from `config.json`'s
// `mcpServers` block (a separate concept — user-curated servers
// the agent connects to at startup). This route lists BOTH so the
// live2d settings window's MCP panel shows whatever's actually
// wired up, regardless of which config file it lives in.
// Connections are owned by the embedded dsh host (one dsh-mcp-client
// row per server, mounted through @/services/mcp/index.ts); the route
// only reads back their last-known state.

import { join } from 'path';
import { spawn } from 'child_process';
import { mkdir, writeFile } from 'fs/promises';
import { Hono } from 'hono';
import { z } from 'zod';
import { probeRemoteMcp } from '@lucky/mcp/probe.js';
import {
  refreshMcpServers,
  snapshotExternalServers,
  connectServer,
  disconnectServer,
  setServerEnabled,
  winResolveCommand,
  readMcpFile,
  invalidateMcpFileCache,
  isNeedsAuth,
  isHttpUrlCommand,
  oauthAuthorization,
  startMcpAuth,
} from '@lucky/mcp/index.js';
import * as registry from '@lucky/registry';
import { getLuckyDir } from '@lucky/home-paths';
import { loadConfig } from '@lucky/settings/store.js';
import { dispatch, EVENTS } from '@lucky/events';
import logger from '@lucky/util-core/logger.js';

const log = logger('mcp-route');

interface McpEntry {
  id: string;
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  /** Static request headers for remote entries (Bearer tokens etc.). */
  headers?: Record<string, string>;
  /** `oauth` parks the server until the mcp_auth flow completes. */
  auth?: string;
  /** Source — `ipc` = mcp.json (managed by this route),
   *  `config` = config.json's mcpServers block (agent runtime). */
  source: 'ipc' | 'config';
}

const MCP_FILE = join(getLuckyDir(), 'mcp.json');

function loadIpcConfig(): { servers: McpEntry[]; disabled: string[] } {
  const file = readMcpFile();
  return {
    servers: (file.servers ?? []).map((s) => ({ ...s, source: 'ipc' as const })),
    disabled: Array.isArray(file.disabled) ? file.disabled : [],
  };
}

function saveIpcConfig(cfg: { servers: McpEntry[]; disabled: string[] }): Promise<void> {
  const dir = getLuckyDir();
  // Strip the `source` discriminator — it's an API-only tag.
  const body = JSON.stringify(
    {
      servers: cfg.servers.map(({ source: _source, ...rest }) => rest),
      disabled: cfg.disabled,
    },
    null,
    2
  );
  invalidateMcpFileCache();
  return mkdir(dir, { recursive: true }).then(() => writeFile(MCP_FILE, body));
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
    // concrete variant so the IPC payload stays uniform. Remote
    // entries keep their url/headers shape (no fake stdio command).
    // A `command` that is an http(s) URL is a legacy remote entry —
    // normalise it so /test never tries to spawn a URL.
    const legacyUrl = 'command' in spec && isHttpUrlCommand(spec.command) ? spec.command.trim() : undefined;
    if ('command' in spec && !legacyUrl) {
      return {
        id: name,
        name,
        command: spec.command,
        args: spec.args ?? [],
        env: spec.env,
        source: 'config' as const,
      };
    }
    return {
      id: name,
      name,
      url: legacyUrl ?? ('url' in spec ? spec.url : undefined),
      ...('headers' in spec && spec.headers ? { headers: spec.headers } : {}),
      ...('auth' in spec && spec.auth ? { auth: spec.auth } : {}),
      source: 'config' as const,
    };
  });
  const byName = new Map<string, McpEntry>();
  for (const s of fromConfig) byName.set(s.name, s);
  for (const raw of ipc.servers) {
    // Same legacy normalisation for mcp.json rows (command slot holding a URL).
    const s: McpEntry = isHttpUrlCommand(raw.command) ? { ...raw, url: raw.command!.trim(), command: undefined } : raw;
    byName.set(s.name, s); // IPC wins on conflict
  }
  return [...byName.values()];
}

/** Disabled server names from the IPC-managed file. Used to annotate
 *  mergedServers with the `enabled` flag for the UI (the same top-level
 *  `disabled` list the pool's live-set filter reads). */
function disabledSet(): Set<string> {
  return new Set(loadIpcConfig().disabled);
}

const app = new Hono();

app.get('/', async (c) => {
  // Hot path — return the static merged config + last-known live status
  // from the dsh rows' in-memory state (a local snapshot read, no probe).
  // The settings window calls this on every paint. Use `?refresh=1` to
  // force a reconnect cycle once (the panel calls it on first mount).
  const url = new URL(c.req.url);
  const forceRefresh = url.searchParams.get('refresh') === '1';
  if (forceRefresh) await refreshMcpServers();
  return c.json({ servers: await buildServerList() });
});

app.get('/refresh', async (c) => {
  // Reconnect every server row (fresh probe on the dsh side); slow.
  // Use sparingly.
  await refreshMcpServers();
  return c.json({ servers: await buildServerList() });
});

/** Search enabled MCP registries (official registry + any custom). Each hit
 *  carries a resolved `spec` (remote url or stdio command) so the frontend can
 *  install it with one tap via the existing POST / (add) — no separate install
 *  endpoint. First search against the official registry fetches a bounded page
 *  set and caches it for the process; subsequent searches are instant. */
app.get('/search', async (c) => {
  const q = c.req.query('q') ?? '';
  if (q.trim().length < 2) return c.json({ results: [] });
  const { results, errors } = await registry.search('mcp', q);
  return c.json({ results, error: errors.length ? errors.join('; ') : undefined });
});

/** Effective MCP sources, for display + the manage-sources UI. */
app.get('/sources', async (c) => {
  return c.json({ sources: await registry.effectiveSources('mcp') });
});

/** Pre-install preview of one MCP server — built-in catalog rows resolve
 *  locally, everything else fetches the official-registry entry through the
 *  resolved source. No disk writes; install still goes through POST /. */
const McpPreviewSchema = z.object({
  id: z.string().min(1),
  registryId: z.string().optional(),
});

app.get('/preview', async (c) => {
  const parsed = McpPreviewSchema.safeParse({
    id: c.req.query('id') ?? '',
    registryId: c.req.query('registryId') || undefined,
  });
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  const { id, registryId } = parsed.data;
  const catalogHit = registry.mcpCatalogDetail(id);
  // Explicit mcp-catalog registryId pins the catalog path; without one, a
  // catalog id match wins so built-in entries work source-less.
  if (registryId ? registryId === 'mcp-catalog' : !!catalogHit) {
    if (!catalogHit) return c.json({ error: 'Not found' }, 404);
    return c.json({ preview: { kind: 'mcp', id, registryId: 'mcp-catalog', ...catalogHit } });
  }
  const sources = await registry.effectiveSources('mcp');
  const src =
    (registryId ? sources.find((s) => s.id === registryId) : undefined) ??
    sources.find((s) => s.id === 'mcp-official') ??
    sources[0];
  if (!src) return c.json({ error: 'No MCP source available' }, 404);
  try {
    const detail = await registry.mcpOfficialDetail(src, id);
    return c.json({ preview: { kind: 'mcp', id, registryId: src.id, ...detail } });
  } catch (e: any) {
    return c.json({ error: e?.message ?? String(e) }, 502);
  }
});

async function buildServerList(): Promise<unknown[]> {
  const servers = mergedServers();
  const live = await snapshotExternalServers();
  const statusById = new Map(live.map((s) => [s.id, s]));
  // Disabled state comes from the top-level `disabled` list in mcp.json
  // (same source of truth as the mcp-client `loadManagedServers` filter).
  const disabled = disabledSet();
  return servers.map((s) => {
    const cached = statusById.get(s.id);
    return {
      id: s.id,
      name: s.name,
      command: s.command ?? '',
      args: s.args ?? [],
      env: s.env,
      url: s.url,
      headers: s.headers,
      auth: s.auth,
      source: s.source,
      // No live row (disabled / parked / never mounted) — the entry's own
      // shape answers, a remote one is never stdio by default.
      transport: cached?.transport ?? (s.url ? 'streamable-http' : 'stdio'),
      // Four distinct states read as one word otherwise. `disabled` is a
      // deliberate config fact (the entry is in mcp.json's disabled list),
      // `mounting` a mount in flight, `error` a verdict from the row or the
      // probe; `idle` is kept for the genuinely unknown case — no live row
      // and nothing in the config saying why.
      status: disabled.has(s.id)
        ? 'disabled'
        : cached
          ? cached.neverProbed
            ? 'idle'
            : cached.status === 'mounting'
              ? 'mounting'
              : cached.error
                ? 'error'
                : 'connected'
          : 'idle',
      toolCount: cached?.toolNames?.length ?? 0,
      lastError: cached?.error,
      // 401/403 (or an OAuth park) is a verdict of its own — the panel offers
      // the authorization flow instead of a blanket failure.
      needsAuth: cached?.needsAuth ?? false,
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
  /** Static request headers — Bearer API keys ride here. */
  headers: z.record(z.string(), z.string()).optional(),
  auth: z.enum(['oauth']).optional(),
});
const AddSchema = z.union([StdioAddSchema, HttpAddSchema]);

app.post('/', async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = AddSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  }
  const cfg = loadIpcConfig();
  const id = parsed.data.name;
  if (cfg.servers.some((s) => s.id === id)) {
    return c.json({ error: 'MCP server with this name already exists' }, 409);
  }
  cfg.servers.push({ id, ...parsed.data, source: 'ipc' as const });
  await saveIpcConfig(cfg);
  log.info({ name: id }, 'mcp added');

  // ONE handshake: the mount's initialize is the verification. A remote
  // entry whose handshake fails is rolled back — a dead endpoint never
  // lands on disk ("add" = verify first, commit only on success). The
  // needs-auth park (OAuth pending) is a designed error, not a handshake
  // failure, so parked entries stay. Stdio keeps the save-either-way
  // contract so the user can fix the manifest and retry.
  const count = await connectServer(id);
  const live = (await snapshotExternalServers()).find((s) => s.id === id);
  if (live?.error && 'url' in parsed.data && !isNeedsAuth(id)) {
    cfg.servers = cfg.servers.filter((s) => s.id !== id);
    await saveIpcConfig(cfg);
    await disconnectServer(id);
    log.info({ name: id }, 'mcp add rolled back — endpoint unreachable');
    return c.json({ error: live.error, needsAuth: live.needsAuth === true }, 502);
  }
  const status = !live || live.neverProbed ? 'connecting' : live.error ? 'error' : 'connected';
  return c.json({
    ok: true,
    id,
    status,
    toolCount: live?.toolNames.length ?? count,
    ...(live?.error ? { error: live.error } : {}),
    // A parked (auth: oauth) entry is saved and awaiting the flow — the
    // renderer treats it as a success with an authorization affordance.
    ...(live?.needsAuth ? { needsAuth: true } : {}),
  });
});

app.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const cfg = loadIpcConfig();
  const before = cfg.servers.length;
  cfg.servers = cfg.servers.filter((s) => s.id !== id);
  if (cfg.servers.length === before) return c.json({ error: 'Not found' }, 404);
  await saveIpcConfig(cfg);
  // Reconcile the dsh rows — the row is gone from the file, so the next
  // push unmounts it and its tools leave the registry.
  await disconnectServer(id);
  return c.json({ ok: true });
});

/** Edit an existing IPC-managed server. Implemented as a remove + add
 *  under the same id so on-disk identity stays canonical; config-sourced
 *  entries (`source: "config"`) are read-only and rejected up here. */
const UpdateSchema = z.union([StdioAddSchema, HttpAddSchema]);
app.put('/:id', async (c) => {
  const id = c.req.param('id');
  const cfg = loadIpcConfig();
  const idx = cfg.servers.findIndex((s) => s.id === id);
  if (idx < 0) return c.json({ error: 'Not found' }, 404);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = UpdateSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  const prev = cfg.servers[idx];
  cfg.servers.splice(idx, 1, { id, ...parsed.data, source: 'ipc' as const });
  // AMEND lifts the id out of `disabled` — editing a manifest implies
  // the user wants this server live; toggle stays the explicit disable.
  if (cfg.disabled?.includes(id)) cfg.disabled = cfg.disabled.filter((n) => n !== id);
  await saveIpcConfig(cfg);
  // connectServer reconciles the dsh rows — the changed spec forces a
  // disconnect + reconnect under the same id. ONE handshake for the whole
  // amend: when a remote spec fails its initialize, the previous manifest
  // is restored (the add modal's historic pre-probe used to guarantee a
  // dead URL never replaced a working entry). Needs-auth park is designed,
  // not a handshake failure — it never triggers the restore.
  const count = await connectServer(id);
  const live = (await snapshotExternalServers()).find((s) => s.id === id);
  if (live?.error && 'url' in parsed.data && !isNeedsAuth(id)) {
    cfg.servers.splice(idx, 1, prev);
    await saveIpcConfig(cfg);
    await connectServer(id);
    log.info({ name: id }, 'mcp amend rolled back — endpoint unreachable');
    return c.json({ error: live.error, needsAuth: live.needsAuth === true }, 502);
  }
  const status = !live || live.neverProbed ? 'connecting' : live.error ? 'error' : 'connected';
  log.info({ name: id }, 'mcp updated');
  return c.json({
    ok: true,
    id,
    status,
    toolCount: live?.toolNames.length ?? count,
    ...(live?.error ? { error: live.error } : {}),
    // A parked (auth: oauth) entry is saved and awaiting the flow — the
    // renderer treats it as a success with an authorization affordance.
    ...(live?.needsAuth ? { needsAuth: true } : {}),
  });
});

// Probe a remote endpoint that isn't saved yet (standalone pre-flight for
// callers that want a verdict without persisting; the add modal verifies
// inside the save handshake instead).
const ProbeSchema = z.object({
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
});
app.post('/test', async (c) => {
  const parsed = ProbeSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  const r = await probeRemoteMcp(parsed.data.url, parsed.data.headers ?? {});
  return c.json(r, r.ok ? 200 : 502);
});

// Test connection. Remote entries: one initialize round-trip over
// Streamable HTTP carrying the entry's static headers plus — for an
// `auth: oauth` entry — the stored access token the live mount presents, so
// an authorized server never answers 401 to a bare probe. Stdio entries:
// spawn the process briefly, see if it stays alive past a 3-second window —
// "does the command exist + can it start". Searches BOTH sources so
// config.json mcpServers entries are testable too.
app.post('/:id/test', async (c) => {
  const id = c.req.param('id');
  const entry = mergedServers().find((s) => s.id === id);
  if (!entry) return c.json({ error: 'Not found' }, 404);
  // Remote entries — including legacy rows whose endpoint sits in the
  // `command` slot: probing a URL beats ENOENT-spawning it.
  if (entry.url || isHttpUrlCommand(entry.command)) {
    const oauth = entry.auth === 'oauth';
    const auth = oauth ? await oauthAuthorization(entry.name) : undefined;
    const r = await probeRemoteMcp((entry.url ?? entry.command)!.trim(), {
      ...(entry.headers ?? {}),
      ...(auth ? { Authorization: auth } : {}),
    });
    // A 401 with a token in hand is a re-authorization verdict, not a
    // missing-credential one — the panel labels both 需要认证, so the
    // distinction only exists in the log (the card's own 授权 affordance
    // covers the user's next step either way).
    if (r.needsAuth && auth) log.warn({ id }, 'stored OAuth token rejected by the endpoint');
    return c.json(r, r.ok ? 200 : 502);
  }
  if (!entry.command) return c.json({ error: 'Not a stdio server (no command)' }, 400);
  const start = Date.now();
  try {
    // Same Windows shim as the live connect — a bare `npx` would ENOENT here
    // too, making every registry server look "unreachable".
    const { command, args } = winResolveCommand(entry.command, entry.args ?? []);
    const child = spawn(command, args, {
      env: { ...process.env, ...(entry.env ?? {}) },
      stdio: 'ignore',
    });
    const timer = setTimeout(() => {
      child.kill();
      return c.json({ ok: true, latencyMs: Date.now() - start });
    }, 3000);
    child.on('error', (err) => {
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

app.post('/:id/toggle', async (c) => {
  const id = c.req.param('id');
  const entry = mergedServers().find((s) => s.id === id);
  if (!entry) return c.json({ error: 'Not found' }, 404);
  // Config-sourced seeds live in config.json — toggling them is
  // out of scope (the user edits config.json directly). The UI
  // hides the affordance; the route enforces it.
  if (entry.source === 'config') return c.json({ error: 'Config-sourced servers are read-only' }, 403);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = McpToggleSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  const r = await setServerEnabled(id, parsed.data.enabled);
  if (!r.ok) return c.json({ error: r.error ?? 'Toggle failed' }, 400);
  // Disabling drops the server's tools from the model and is one stray click
  // away on a card-sized target, so it logs at warn — info is filtered at the
  // default level and would leave it silent. Enabling is deliberate and
  // self-evident on the next paint.
  if (parsed.data.enabled) log.info({ id }, 'mcp server enabled');
  else log.warn({ id }, 'mcp server disabled');
  dispatch(EVENTS.MCP_ENABLED_CHANGED, { id, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});

// Start the OAuth flow for a parked server. The flow opens a browser and
// waits up to five minutes for the localhost callback, so it runs in the
// background: 202 means "flow started" and nothing more — the panel's next
// list paint shows the outcome (needsAuth clears, tools appear).
app.post('/:id/auth', async (c) => {
  const id = c.req.param('id');
  if (!mergedServers().some((s) => s.id === id)) return c.json({ error: 'Not found' }, 404);
  const r = startMcpAuth(id);
  if (!r.ok) return c.json({ error: r.error }, 400);
  log.info({ id }, 'mcp oauth flow started');
  return c.json({ ok: true, status: 'authorizing' }, 202);
});

export default app;
