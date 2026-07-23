// Bash execution engine — async streaming, timeout-bound, output-capped,
// abort-aware. Background tasks live in a session-scoped registry and are
// polled / killed via the `bash_output` tool. Extracted verbatim from the
// former monolithic `tools.ts`; `runShell` is also reused by the agent
// worktree helpers (coordinator/, P4) for git invocations.
import { spawn, type ChildProcess } from "child_process";
import { randomUUID } from "crypto";
import { bus, EVENTS } from "@/services/events.js";
import { decodeBuffer } from "@/utils/bash/decode.js";

export const BASH_OUTPUT_CAP = 30 * 1024;
export const BASH_BG_OUTPUT_CAP = 1024 * 1024;
export const BASH_TIMEOUT_DEFAULT = 120_000;
export const BASH_TIMEOUT_MAX = 600_000;
export const BASH_BG_TTL_MS = 60 * 60 * 1000;
export const BASH_KILL_GRACE_MS = 5_000;

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  /** True iff WE explicitly killed the process. */
  interrupted: boolean;
}

// Tilde expansion at the JS layer — Windows shells don't honour `~`.
// Boundary chars cover every token-start bash recognises.
export function expandHome(input: string): string {
  const home = (process.env.USERPROFILE || process.env.HOME || "").replace(/\\/g, "/");
  if (!home) return input;
  return input.replace(/(^|[\s;&|"'()<>=`,:])~(?!\w)/g, (_, pre) => `${pre}${home}`);
}

/** Locate Git Bash on Windows. Falls back to `bash` on PATH for non-Windows.
 *  Cached at module scope — the lookup walks the registry / PATH once. */
let _gitBashCache: string | undefined;
export function findGitBash(): string | undefined {
  if (_gitBashCache !== undefined) return _gitBashCache;
  if (process.platform !== "win32") { _gitBashCache = ""; return undefined; }
  const candidates: string[] = [];
  const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const pf64 = process.env.ProgramFiles ?? "C:\\Program Files";
  for (const root of [pf86, pf64]) {
    candidates.push(`${root}\\Git\\bin\\bash.exe`);
    candidates.push(`${root}\\Git\\usr\\bin\\bash.exe`);
  }
  for (const c of candidates) {
    try {
      const { existsSync } = require("node:fs") as typeof import("node:fs");
      if (existsSync(c)) { _gitBashCache = c; return c; }
    } catch { /* keep searching */ }
  }
  _gitBashCache = "";
  return undefined;
}

// (command, shell, cwd) triple for spawn(). Windows Git-Bash-or-cmd.exe
// fallback lives here.
export function buildSpawnArgs(command: string, cwd?: string): { finalCmd: string; shell: string | true; cwd?: string } {
  const isWin = process.platform === "win32";
  const bashPath = isWin ? findGitBash() : undefined;
  const finalCmd = isWin && bashPath ? command : isWin ? `chcp 65001 > nul && ${expandHome(command)}` : expandHome(command);
  return { finalCmd, shell: bashPath ?? true, cwd: cwd ? expandHome(cwd) : undefined };
}

/** Drain a child-process stream into Buffer chunks, capped at `cap` bytes.
 *  Returns synchronously a `{ chunks, bytesSeen }` handle so callers can
 *  subscribe to the kept chunk array and read bytesSeen at settle time;
 *  `bytesSeen` is the live total the producer sent (capped by the
 *  accumulator below, but onDelta still fires for every byte). */
function drainWithCap(
  stream: NodeJS.ReadableStream | null,
  cap: number,
  onDelta?: (delta: number) => void,
  onChunk?: (chunk: Buffer) => void,
): { chunks: Buffer[]; bytesSeen: number } {
  const chunks: Buffer[] = [];
  const result = { chunks, bytesSeen: 0 };
  if (!stream) return result;
  let bytesRetained = 0;
  stream.on("data", (chunk: Buffer | string) => {
    const piece = typeof chunk === "string" ? Buffer.from(chunk, "utf-8") : chunk;
    result.bytesSeen += piece.length;
    onDelta?.(piece.length);
    onChunk?.(piece);
    if (bytesRetained < cap) {
      const room = cap - bytesRetained;
      const keep = piece.length <= room ? piece : piece.subarray(0, room);
      chunks.push(keep);
      bytesRetained += keep.length;
    }
  });
  return result;
}

// Line-aware truncation: keep head + tail, drop the middle on a line
// boundary. `bytesSeen` is the raw byte count from the producer; the
// function operates on decoded text so `omitted` is in chars.
export function truncateLineAware(text: string, bytesSeen: number, cap: number): string {
  if (text.length === 0 || bytesSeen <= cap) return text;
  const half = cap / 2;
  let headEnd = text.lastIndexOf("\n", Math.floor(half));
  if (headEnd <= 0) headEnd = Math.floor(half);
  let tailStart = text.indexOf("\n", text.length - Math.floor(half));
  if (tailStart < headEnd) tailStart = text.length - Math.floor(half);
  const omittedChars = tailStart - headEnd;
  const omittedLines = (text.slice(headEnd, tailStart).match(/\n/g) ?? []).length;
  return `${text.slice(0, headEnd)}\n[... ${omittedChars} chars / ${omittedLines} lines omitted ...]\n${text.slice(tailStart)}\n[truncated: ${bytesSeen} bytes captured, capped at ${cap} bytes]`;
}

// Background task registry, session-scoped so concurrent sessions can't
// collide on ids, query each other's output, or kill each other's processes.
export interface BgTask {
  sessionId: string;
  commands: string[];
  description?: string;
  child: ChildProcess;
  promise: Promise<ShellResult>;
  /** Retained raw chunks per stream (≤ BASH_BG_OUTPUT_CAP bytes). */
  stdout: Buffer[];
  stderr: Buffer[];
  /** Total bytes observed on each stream (ignoring the cap). */
  stdoutSeen: number;
  stderrSeen: number;
  startedAt: number;
  done: boolean;
  result?: ShellResult;
  /** Set by `killBgTask` when WE kill the process. Distinct from
   *  signal-terminated exits (SIGPIPE, SIGSEGV) which are not our doing. */
  killedByUs: boolean;
}

const bgTasksBySession = new Map<string, Map<string, BgTask>>();

export function bgTasksFor(sessionId: string): Map<string, BgTask> {
  let m = bgTasksBySession.get(sessionId);
  if (!m) {
    m = new Map();
    bgTasksBySession.set(sessionId, m);
  }
  return m;
}

// SIGTERM, with SIGKILL escalation after BASH_KILL_GRACE_MS. Idempotent —
// re-invocations clear any pending SIGKILL timer before scheduling a fresh
// one, so timeout+abort races don't stack timers (review finding #6).
export function killWithGrace(child: ChildProcess, timers: { sigkill?: NodeJS.Timeout }) {
  child.kill("SIGTERM");
  if (timers.sigkill) clearTimeout(timers.sigkill);
  timers.sigkill = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {}
  }, BASH_KILL_GRACE_MS);
  timers.sigkill.unref();
}

// Decode-and-truncate one stream. `drain.bytesSeen` is the raw byte count
// (post-cap the retained `chunks` may be smaller) so the cap check uses
// `bytesSeen` and the truncation marker reports `bytesSeen` too. The
// truncation function operates on decoded chars — keeping byte/char usage
// consistent across the pipeline (review finding #2).
export function decodeStream(drain: { chunks: Buffer[]; bytesSeen: number }, cap: number): string {
  const text = decodeBuffer(Buffer.concat(drain.chunks));
  return drain.bytesSeen > cap ? truncateLineAware(text, drain.bytesSeen, cap) : text;
}

// Background task service. Caller (bashTool) hands off commands, gets a
// task id back. The internal Promise never resolves to the tool — the tool
// returns immediately. `bash_output` queries `getBgTask(id, sessionId)` later.
export function spawnBackground(commands: string[], description: string | undefined, sessionId: string, cwd: string | undefined): string {
  // 16 hex chars = 64 bits of entropy — birthday collision at ~4 billion
  // ids. Long-running sessions that fire >65k background tasks (e.g.
  // cron-driven dev loops) used to hit the old 32-bit cap.
  const id = `bash_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  // Join the command batch with `&&` separators so a non-zero exit in any
  // command short-circuits the rest. Foreground does the same thing
  // manually so it can label each block; background is one shell process.
  const joined = commands.join(" && ");
  const args = buildSpawnArgs(joined, cwd);
  const child = spawn(args.finalCmd, { shell: args.shell, windowsVerbatimArguments: false, cwd: args.cwd });
  const entry: BgTask = {
    sessionId,
    commands,
    description,
    child,
    promise: undefined as any, // assigned below
    stdout: [],
    stderr: [],
    stdoutSeen: 0,
    stderrSeen: 0,
    startedAt: Date.now(),
    done: false,
    killedByUs: false,
  };
  // drainWithCap tracks bytesSeen AND bytesRetained internally; entry
  // reads those off the returned DrainResult instead of double-counting.
  const stdoutDrain = drainWithCap(
    child.stdout,
    BASH_BG_OUTPUT_CAP,
    (delta) => {
      entry.stdoutSeen += delta;
    },
    // Stream every chunk to the bus so the WS bridge / live2d frontend can
    // surface live output without waiting for the LLM to poll bash_output.
    (chunk) =>
      bus.emit(EVENTS.BG_TASK_OUTPUT, {
        sessionId,
        id,
        stream: "stdout" as const,
        data: chunk.toString("utf-8"),
        bytesSeen: entry.stdoutSeen,
      }),
  );
  const stderrDrain = drainWithCap(
    child.stderr,
    BASH_BG_OUTPUT_CAP,
    (delta) => {
      entry.stderrSeen += delta;
    },
    (chunk) =>
      bus.emit(EVENTS.BG_TASK_OUTPUT, {
        sessionId,
        id,
        stream: "stderr" as const,
        data: chunk.toString("utf-8"),
        bytesSeen: entry.stderrSeen,
      }),
  );
  entry.stdout = stdoutDrain.chunks;
  entry.stderr = stderrDrain.chunks;

  // Single `settle` closure used by BOTH close and error handlers —
  // GC schedules from here so both paths clean up.
  const scheduleGc = () => setTimeout(() => bgTasksFor(sessionId).delete(id), BASH_BG_TTL_MS).unref();

  entry.promise = new Promise<ShellResult>((resolve) => {
    const settle = (result: ShellResult) => {
      entry.done = true;
      entry.result = result;
      scheduleGc();
      // Surface to WS bus so the live2d frontend / API consumers can react.
      bus.emit(EVENTS.BG_TASK_DONE, { sessionId, id, result });
      resolve(result);
    };
    child.on("close", (code, signal) => {
      settle({
        stdout: decodeStream(stdoutDrain, BASH_BG_OUTPUT_CAP),
        stderr: decodeStream(stderrDrain, BASH_BG_OUTPUT_CAP),
        exitCode: code,
        signal,
        // `interrupted` only when WE killed the process via bash_output —
        // a child that crashes / gets SIGPIPE / SIGSEGV is not us.
        interrupted: entry.killedByUs,
      });
    });
    child.on("error", (err) => {
      settle({
        stdout: "",
        stderr: err.message,
        exitCode: null,
        signal: null,
        interrupted: false,
      });
    });
  });
  bgTasksFor(sessionId).set(id, entry);
  return id;
}

// Service-method facade for bash_output — keeps the tool from poking
// module state directly (review finding #8).
export function getBgTask(id: string, sessionId: string): BgTask | null {
  return bgTasksFor(sessionId).get(id) ?? null;
}

export function killBgTask(id: string, sessionId: string): { ok: boolean; alreadyDone: boolean } {
  const entry = bgTasksFor(sessionId).get(id);
  if (!entry) return { ok: false, alreadyDone: false };
  if (entry.done) return { ok: false, alreadyDone: true };
  entry.killedByUs = true;
  // Reuse the SIGTERM → SIGKILL grace helper so semantics stay aligned
  // with foreground kill (one timer per call, no stacking).
  killWithGrace(entry.child, {});
  return { ok: true, alreadyDone: false };
}

export async function runShell(command: string, opts: { timeoutMs: number; signal?: AbortSignal; cwd?: string }): Promise<ShellResult> {
  const args = buildSpawnArgs(command, opts.cwd);

  return new Promise((resolve) => {
    const child = spawn(args.finalCmd, {
      shell: args.shell,
      windowsVerbatimArguments: false,
      cwd: args.cwd,
    });
    const stdoutDrain = drainWithCap(child.stdout, BASH_OUTPUT_CAP);
    const stderrDrain = drainWithCap(child.stderr, BASH_OUTPUT_CAP);
    const timers: { sigkill?: NodeJS.Timeout } = {};
    let killedByUs = false;

    // `settled` guard: Node fires `close` AND `error` in some failure
    // modes (spawn EACCES, custom shell wrappers) — without this both
    // resolve the promise and post-resolve cleanup runs twice (review
    // finding #5).
    let settled = false;
    const settle = (result: ShellResult) => {
      if (settled) return;
      settled = true;
      if (timers.sigkill) clearTimeout(timers.sigkill);
      clearTimeout(timeoutTimer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const kill = () => {
      if (killedByUs) return;
      killedByUs = true;
      killWithGrace(child, timers);
    };
    const timeoutTimer = setTimeout(kill, opts.timeoutMs);
    const onAbort = () => kill();
    opts.signal?.addEventListener("abort", onAbort);

    child.on("close", (code, signal) => {
      settle({
        stdout: decodeStream(stdoutDrain, BASH_OUTPUT_CAP),
        stderr: decodeStream(stderrDrain, BASH_OUTPUT_CAP),
        exitCode: code,
        signal,
        // `interrupted` is sourced from `killedByUs` (set by timeout/abort
        // kill) — NOT from `signal` here. A SIGPIPE/SIGSEGV self-termination
        // is not "us" interrupting the process (review finding #4).
        interrupted: killedByUs,
      });
    });
    child.on("error", (err) => {
      settle({
        stdout: "",
        stderr: err.message,
        exitCode: null,
        signal: null,
        interrupted: killedByUs,
      });
    });
  });
}
