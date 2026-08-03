/** ACP module entry — per-session CliAcpSession registry + lifecycle, and the
 *  CLI-agent management helpers (detection / probe / health) backing the
 *  `/api/v1/agents/*` management endpoints. The turn driver (`turn.ts`) is the
 *  `invoke()` branch; this module owns process/session identity. */

import { Writable, Readable } from "node:stream";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { client, ndJsonStream, methods, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { CliAcpSession, type CliHandshake } from "./session.js";
import { spawnCli, type CliSpawnSpec } from "@/agents/cc-cli/spawn.js";
import { killWithGrace } from "@/agents/tools/bash/shell.js";
import logger from "@/utils/logger.js";

const log = logger("acp");

const sessions = new Map<string, CliAcpSession>();

/** Get (or lazily create) the live ACP session for an acp agent. */
export function getAcpSession(sessionId: string, spec: CliSpawnSpec): CliAcpSession {
  const existing = sessions.get(sessionId);
  if (existing && !existing.closed) return existing;
  if (existing) sessions.delete(sessionId);
  const s = new CliAcpSession(sessionId, spec);
  sessions.set(sessionId, s);
  return s;
}

export function isAcpSessionLive(sessionId: string): boolean {
  return sessions.get(sessionId)?.closed === false;
}

/** Dispose one acp session (agent delete / session reset). */
export function disposeAcpSession(sessionId: string): void {
  const s = sessions.get(sessionId);
  if (!s) return;
  s.dispose();
  sessions.delete(sessionId);
}

/** Tear down every live ACP session + CLI child. Backend shutdown hook. */
export function cleanupAcpClients(): void {
  for (const s of sessions.values()) s.dispose();
  sessions.clear();
  log.info({ live: sessions.size }, "acp clients cleaned up");
}

// ---------------------------------------------------------------------------
// Management / health
// ---------------------------------------------------------------------------

export interface ManagedAgentRow {
  id: string;
  name: string;
  backend: string;
  agent_type: "acp";
  agent_source: "internal" | "custom";
  command: string;
  args: string[];
  env?: Record<string, string>;
  enabled: boolean;
  installed: boolean;
  available: boolean;
  status: "online" | "offline" | "missing" | "needs_auth" | "unchecked";
  last_check_error_code?: string;
  last_check_error_message?: string;
  handshake?: CliHandshake;
  /** Brand logo / icon (data URL or path) — AionUi `agent_metadata.icon/avatar`
   *  parity, rendered by the frontend pill bar + cards. */
  avatar?: string | null;
  icon?: string | null;
}

// Known ACP CLIs with their brand logo (SVG data URL — aioncore parity: the
// management catalog carries `icon`/`avatar` so the frontend renders each
// agent's own mark instead of a generic fallback).
const CLAUDE_LOGO = "data:image/svg+xml;utf8," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">' +
  '<circle cx="16" cy="16" r="2.4" fill="#D97757"/>' +
  '<g stroke="#D97757" stroke-width="2.4" stroke-linecap="round">' +
  '<path d="M16 3.2v5.6"/><path d="M16 23.2v5.6"/><path d="M3.2 16h5.6"/><path d="M23.2 16h5.6"/>' +
  '<path d="M6.6 6.6l4 4"/><path d="M21.4 21.4l4 4"/><path d="M25.4 6.6l-4 4"/><path d="M10.6 21.4l-4 4"/>' +
  '</g></svg>');
const CODEX_LOGO = "data:image/svg+xml;utf8," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<path d="M16 3c.9 7.2 3.1 12.1 13 13-9.9.9-12.1 5.8-13 13-.9-7.2-3.1-12.1-13-13 9.9-.9 12.1-5.8 13-13z" fill="#111"/>' +
  '</svg>');

const KNOWN_CLIS = [
  { id: "claude", name: "Claude", command: "claude", args: [] as string[], avatar: CLAUDE_LOGO },
  { id: "codex", name: "Codex", command: "codex", args: [] as string[], avatar: CODEX_LOGO },
];

/** Resolve a bare command to a path (where/which), or null when absent. */
function resolveCommand(command: string): string | null {
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const r = spawnSync(cmd, [command], { encoding: "utf-8", timeout: 5_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    if (r.status !== 0) return null;
    const first = (r.stdout ?? "").split(/\r?\n/)[0]?.trim();
    return first || null;
  } catch { return null; }
}

/** A command "exists" when it's an absolute/relative path on disk, or a bare
 *  name resolvable via PATH. Absolute paths (e.g. a custom agent pointing at
 *  `node.exe`) must not go through `where`. */
function commandExists(command: string): boolean {
  if (/[\\/]/.test(command)) return existsSync(command);
  return resolveCommand(command) !== null;
}

let binaryIndex: Record<string, boolean> | null = null;

/** Warm/cached "is this CLI installed" index (rebuilt lazily on demand). */
export function cliInstalled(command: string): boolean {
  if (!binaryIndex) binaryIndex = {};
  if (!(command in binaryIndex)) binaryIndex[command] = commandExists(command);
  return binaryIndex[command];
}

export function invalidateCliIndex(): void { binaryIndex = null; }

/** Result of a CLI probe (status + diagnostics + handshake). */
export interface CliProbeResult {
  status: ManagedAgentRow["status"];
  errorCode?: string;
  errorMessage?: string;
  handshake?: CliHandshake;
}

/** Short-TTL probe cache so the management list's per-CLI status doesn't
 *  re-spawn a CLI on every poll. Keyed by command+args; expired entries are
 *  re-probed. Health checks / test-connection bypass via `force`. */
const probeCache = new Map<string, { at: number; result: CliProbeResult }>();
const PROBE_TTL_MS = 30_000;

function probeKey(spec: CliSpawnSpec): string {
  return `${spec.command}|${JSON.stringify(spec.args ?? [])}|${spec.env ? JSON.stringify(spec.env) : ""}`;
}

export function getCachedProbe(spec: CliSpawnSpec): CliProbeResult | undefined {
  const hit = probeCache.get(probeKey(spec));
  if (hit && Date.now() - hit.at < PROBE_TTL_MS) return hit.result;
  return undefined;
}

/** Probe a CLI spec's ACP handshake. Returns the wire status + diagnostics.
 *  Never leaves a process behind. Cached for PROBE_TTL_MS unless `force`. */
export async function checkCliStatus(
  spec: CliSpawnSpec,
  opts?: { force?: boolean },
): Promise<CliProbeResult> {
  if (!opts?.force) {
    const cached = getCachedProbe(spec);
    if (cached) return cached;
  }
  const result = await probeOnce(spec);
  probeCache.set(probeKey(spec), { at: Date.now(), result });
  return result;
}

/** The actual spawn + ACP handshake probe (no caching). */
async function probeOnce(spec: CliSpawnSpec): Promise<CliProbeResult> {
  // Fast path: a command absent from PATH/disk is `missing` — no spawn needed.
  // (Bare names get wrapped in `cmd /d /s /c` on Windows, which spawns fine and
  // only fails the ACP handshake — pre-checking keeps the probe instant.)
  if (!commandExists(spec.command)) {
    return { status: "missing", errorCode: "command_not_found", errorMessage: `command not found: ${spec.command}` };
  }
  const timers: { sigkill?: NodeJS.Timeout } = {};
  let proc: ReturnType<typeof spawnCli> | null = null;
  try {
    proc = spawnCli(spec);
  } catch (e: any) {
    return { status: "missing", errorCode: "spawn_failed", errorMessage: e?.message ?? String(e) };
  }
  // A spawn error (e.g. ENOENT — command not on PATH) settles within ~1s;
  // classify it as `missing` rather than an ACP failure.
  const spawnErr = await proc.spawnError;
  if (spawnErr) {
    killWithGrace(proc.child, timers);
    return { status: "missing", errorCode: "spawn_failed", errorMessage: spawnErr.message };
  }
  try {
    const input = Writable.toWeb(proc.child.stdin) as WritableStream<Uint8Array>;
    const output = Readable.toWeb(proc.child.stdout) as ReadableStream<Uint8Array>;
    const app = client({ name: "lucky" });
    let handshake: CliHandshake | null = null;
    await withTimeout(
      app.connectWith(ndJsonStream(input, output), async (ctx) => {
        const init = await ctx.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: "lucky", version: "0.1.0" },
        });
        handshake = {
          protocolVersion: String(init.protocolVersion),
          agentInfo: init.agentInfo ?? null,
          authMethods: (init.authMethods ?? []).map((a) => (a as { id?: string }).id ?? "auth"),
        };
        if ((init.authMethods?.length ?? 0) > 0) throw new Error("__auth_required__");
        const sessionResp = await ctx.request(methods.agent.session.new, { cwd: spec.cwd ?? process.cwd(), mcpServers: [] }) as {
          sessionId: string;
          modes?: { availableModes?: string[] } | null;
        };
        handshake.modes = sessionResp.modes?.availableModes ?? undefined;
        await ctx.request(methods.agent.session.delete, { sessionId: sessionResp.sessionId }).catch(() => {});
      }),
      12_000,
    );
    return { status: "online", handshake: handshake ?? undefined };
  } catch (e: any) {
    const msg = e?.message ?? String(e);
    if (msg.includes("__auth_required__") || /auth/i.test(msg)) {
      return { status: "needs_auth", errorCode: "auth_required", errorMessage: msg, handshake: undefined };
    }
    return { status: "offline", errorCode: "acp_init_failed", errorMessage: msg };
  } finally {
    if (proc) killWithGrace(proc.child, timers);
  }
}

/** Build the management catalog: known CLIs (status probed) + custom acp
 *  agents from the persisted defs. Statuses are probed live per call. */
export async function listManagedAgents(
  getCustom: () => Array<{ id: string; name: string; spec: CliSpawnSpec; enabled: boolean }>,
): Promise<ManagedAgentRow[]> {
  const rows: ManagedAgentRow[] = [];
  for (const known of KNOWN_CLIS) {
    const installed = cliInstalled(known.command);
    const base: ManagedAgentRow = {
      id: known.id,
      name: known.name,
      backend: known.command,
      agent_type: "acp",
      agent_source: "internal",
      command: known.command,
      args: known.args,
      avatar: known.avatar,
      icon: known.avatar,
      enabled: true,
      installed,
      available: false,
      status: installed ? "unchecked" : "missing",
    };
    if (installed) {
      const probe = await checkCliStatus({ command: known.command, args: known.args });
      Object.assign(base, { status: probe.status, last_check_error_code: probe.errorCode, last_check_error_message: probe.errorMessage, handshake: probe.handshake, available: probe.status === "online" });
    }
    rows.push(base);
  }
  for (const c of getCustom()) {
    const installed = cliInstalled(c.spec.command.split(/\s+/)[0]);
    const base: ManagedAgentRow = {
      id: c.id,
      name: c.name,
      backend: c.spec.command,
      agent_type: "acp",
      agent_source: "custom",
      command: c.spec.command,
      args: c.spec.args ?? [],
      env: c.spec.env,
      enabled: c.enabled,
      installed,
      available: false,
      status: installed ? "unchecked" : "missing",
    };
    if (installed) {
      const probe = await checkCliStatus(c.spec);
      Object.assign(base, { status: probe.status, last_check_error_code: probe.errorCode, last_check_error_message: probe.errorMessage, handshake: probe.handshake, available: probe.status === "online" });
    }
    rows.push(base);
  }
  return rows;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timed out")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
