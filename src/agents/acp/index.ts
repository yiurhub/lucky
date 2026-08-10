/** ACP module entry — per-session CliAcpSession registry + lifecycle, and the
 *  CLI-agent management helpers (detection / probe / health) backing the
 *  `/api/v1/agents/*` management endpoints. The turn driver (`turn.ts`) is the
 *  `invoke()` branch; this module owns process/session identity. */

import { Writable, Readable } from "node:stream";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { client, ndJsonStream, methods, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { CliAcpSession, type CliHandshake } from "./session.js";
import { CliBridgeSession } from "./bridge-session.js";
import { spawnCli, resolveSpawnArgv, type CliSpawnSpec } from "@/agents/cc-cli/spawn.js";
import { killWithGrace, MSYS_ENV } from "@/agents/tools/bash/shell.js";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("acp");

const sessions = new Map<string, CliAcpSession | CliBridgeSession>();

/** Get (or lazily create) the live session for an acp agent. Known CLIs
 *  (claude/codex/gemini) don't speak ACP — they get a CliBridgeSession that
 *  spawns `<cli> -p --output-format stream-json` per turn; custom ACP agents
 *  keep the CliAcpSession (the SDK client). */
export function getAcpSession(sessionId: string, spec: CliSpawnSpec): CliAcpSession | CliBridgeSession {
  const existing = sessions.get(sessionId);
  if (existing && !existing.closed) return existing;
  if (existing) sessions.delete(sessionId);
  const s = isKnownCliCommand(spec.command)
    ? new CliBridgeSession(sessionId, spec)
    : new CliAcpSession(sessionId, spec);
  sessions.set(sessionId, s);
  return s;
}

export function isAcpSessionLive(sessionId: string): boolean {
  return sessions.get(sessionId)?.closed === false;
}

/** Read the live ACP session for a sessionId WITHOUT spawning — returns null
 *  when no session exists or it has been disposed. Use this for read-only route
 *  handlers (config-options / commands) that must not trigger a CLI spawn; only
 *  `getAcpSession` (the turn path) lazily creates + handshakes. */
export function getLiveAcpSession(sessionId: string): CliAcpSession | CliBridgeSession | null {
  const s = sessions.get(sessionId);
  return s && !s.closed ? s : null;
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
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><title>Claude</title>' +
  '<path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" fill="#D97757" fill-rule="nonzero"/></svg>');
const CODEX_LOGO = "data:image/svg+xml;utf8," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><title>Codex</title>' +
  '<path fill="#000" fill-rule="evenodd" d="M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z"/></svg>');

// AionUi managed-agent contract (agentTypes.ts `bridge_binary` parity): a
// known CLI = its `primary` binary (the vendor CLI, e.g. `claude`) plus a
// `bridge` — the ACP-speaking entrypoint lucky actually spawns. Bare
// `claude`/`codex` are NOT ACP servers; probing them directly opens a chat
// REPL that answers the handshake with prose (the "Failed to parse JSON
// message" spam), so the bridge adapter is the only thing that should ever
// be spawned for a known agent.
// Gemini CLI — placeholder brand mark (Google Gemini's four-point spark).
// NOTE: the ACP bridge binary name ("gemini-acp") follows the claude/codex
// convention but must be verified for Google's Gemini CLI (it may ship a
// different ACP entrypoint); if the bridge isn't on PATH the row correctly
// shows status "missing", and the user can override via a custom acp agent
// (POST /api/v1/agents/custom).
const GEMINI_LOGO = "data:image/svg+xml;utf8," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><title>Gemini</title>' +
  '<path d="M12 2c.3 4.7 4.3 8.7 9 9-4.7.3-8.7 4.3-9 9-.3-4.7-4.3-8.7-9-9 4.7-.3 8.7-4.3 9-9z" fill="#1C69FF"/></svg>',
);

const KNOWN_CLIS = [
  // `needsBridge`: these CLIs don't speak ACP natively — sessions run through
  // CliBridgeSession (`claude -p --output-format stream-json --verbose`),
  // never a direct ACP handshake (bare claude/codex answer with REPL prose).
  { id: "claude", name: "Claude", primary: "claude", args: [] as string[], avatar: CLAUDE_LOGO, needsBridge: true },
  { id: "codex", name: "Codex", primary: "codex", args: [] as string[], avatar: CODEX_LOGO, needsBridge: true },
  { id: "gemini", name: "Gemini CLI", primary: "gemini", args: [] as string[], avatar: GEMINI_LOGO, needsBridge: true },
];

/** True when a spawn command is a known CLI primary (claude/codex/gemini) —
 *  such agents run through CliBridgeSession, not the ACP client. */
export function isKnownCliCommand(command: string): boolean {
  const base = command.split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat)$/i, "") ?? command;
  return KNOWN_CLIS.some((k) => k.primary === base);
}

/** Resolve a known CLI (claude/codex/gemini) by id to its spawn spec (the
 *  actual CLI binary, not a bridge). Known CLIs are NOT in the agent registry
 *  (they're hardcoded), so the management health-check route falls back to
 *  this to probe them directly instead of 404-ing. Returns null for an
 *  unknown id. */
export function getKnownCliById(id: string): CliSpawnSpec | null {
  const known = KNOWN_CLIS.find((k) => k.id === id);
  if (!known) return null;
  return { command: known.primary, args: known.args };
}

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

/** Bridge probe for known CLIs (claude/codex/gemini): spawn `<cli> -p "Say
 *  OK" --output-format json` and verify the terminal line is a valid result.
 *  These CLIs don't speak ACP, so the initialize/session/new handshake probe
 *  would fail against their REPL prose output. */
async function probeBridgeOnce(spec: CliSpawnSpec): Promise<CliProbeResult> {
  const { command, args } = resolveSpawnArgv(spec);
  const cwd = spec.cwd ? spec.cwd : getLuckyDir();
  const child = spawn(command, [...args, "-p", "Say OK", "--output-format", "json"], {
    shell: false,
    windowsHide: true,
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...MSYS_ENV, ...spec.env },
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
  child.stderr.on("data", (d: Buffer) => { err += d.toString(); });
  const exit = await new Promise<number | null>((resolve) => {
    const t = setTimeout(() => { try { child.kill("SIGTERM"); } catch { /* gone */ } }, 15_000);
    child.on("close", (code) => { clearTimeout(t); resolve(code); });
  });
  const lastLine = out.trim().split(/\r?\n/).pop() ?? "";
  try {
    const parsed = JSON.parse(lastLine);
    if (parsed && (parsed.type === "result" || typeof parsed.result === "string")) {
      return {
        status: "online",
        handshake: { protocolVersion: "1", agentInfo: { name: spec.command }, authMethods: [] },
      };
    }
  } catch { /* not JSON — fall through to offline */ }
  return {
    status: "offline",
    errorCode: "acp_init_failed",
    errorMessage: err.trim() || `CLI did not return a valid result (exit ${exit})`,
  };
}

/** The actual spawn + ACP handshake probe (no caching). */
async function probeOnce(spec: CliSpawnSpec): Promise<CliProbeResult> {
  // Known CLIs don't speak ACP — probe them through the CLI bridge instead.
  if (isKnownCliCommand(spec.command)) return probeBridgeOnce(spec);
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
    // Known CLIs are probed through the bridge (`<cli> -p --output-format
    // json`), not an ACP handshake — bare claude/codex answer with REPL prose.
    // The row reports the actual CLI binary as `command` (no bridge binary).
    const primaryInstalled = cliInstalled(known.primary);
    const base: ManagedAgentRow = {
      id: known.id,
      name: known.name,
      backend: known.primary,
      agent_type: "acp",
      agent_source: "internal",
      command: known.primary,
      args: known.args,
      avatar: known.avatar,
      icon: known.avatar,
      enabled: true,
      installed: primaryInstalled,
      available: false,
      status: primaryInstalled ? "unchecked" : "missing",
      last_check_error_code: primaryInstalled ? undefined : "command_not_found",
      last_check_error_message: primaryInstalled ? undefined : `CLI not found: ${known.primary}`,
    };
    if (primaryInstalled) {
      const probe = await checkCliStatus({ command: known.primary, args: known.args });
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
