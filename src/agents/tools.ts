import { tool as lcTool } from "langchain";
import type { StructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { interrupt } from "@langchain/langgraph";
import { spawn, type ChildProcess } from "child_process";
import { mkdir as mkdirAsync, writeFile as writeFileAsync } from "fs/promises";
import { join } from "path";
import iconv from "iconv-lite";
import { writeFile, readFile, findFiles, getFileSize } from "@/services/filesystem.js";
import { searchWeb } from "@/services/web-search.js";
import { getPersona, getSessionPersona, writePersona } from "@/services/persona.js";
import { findGitBash } from "@/services/shell.js";
import { drainWithCap } from "@/services/stream.js";
import { bus, EVENTS } from "@/services/events.js";
import { getLuckyDir } from "@/config/index.js";
import { setMode } from "./mode-store.js";
import { DEFAULT_SESSION } from "./state.js";
import type { Persona } from "@/config/schemas.js";
import type { ReadLinesResult } from "@/services/filesystem.js";
import logger from "@/utils/logger.js";

const log = logger("tools");

export enum InteractiveType {
  Ask = "ask",
  ToolApproval = "tool_approval",
}

// ── Tool-output limits ──────────────────────────────────────────────────────
// read/write have no tool-level caps — whatever the LLM asks to read
// comes back in full, whatever it passes to `content` lands on disk.

/** Per-tool rendering metadata consumed by the TUI and agent graph. */
export interface ToolMeta {
  /** Keys from tool args to extract as a display label. E.g. `["command"]` shows `● bash (npx tsc)`. */
  displayKeys: string[];
  /** If true, render the tool result as a highlighted diff. Used by `write`. */
  showDiff?: boolean;
  /** Approval risk level. "high" triggers an explicit confirm prompt in interactive mode. */
  riskLevel?: "low" | "medium" | "high";
  /** When set, the tool requires user interaction before completing. */
  interactive?: InteractiveType;
  /** If true, render actual execution time as a footer below the tool result.
   *  Measured by the adapter between tool_start and tool_end events. */
  timing?: boolean;
  /** True if the tool mutates a file (write/update/edit_persona). In
   *  `accept-edits` mode these are auto-approved; other tools still
   *  prompt. Tools declare this on themselves — no hardcoded name list. */
  mutates?: boolean;
  /** True if the tool is read-only (read/find/web_search/skill/ask).
   *  In `plan` mode the bound tool set is filtered to these. Tools
   *  declare this on themselves — no hardcoded name list. */
  readOnly?: boolean;
}

export const toolMeta: Record<string, ToolMeta> = {};

/** Register ToolMeta onto a LangChain tool, auto-inserting into toolMeta map */
const ToolMeta = (meta: ToolMeta) => <T extends { name: string }>(tool: T): T => {
  toolMeta[tool.name] = meta;
  return tool;
};

/** Inline label shown after a tool name (e.g. `bash (npx tsc)`), built from the
 *  tool's declared displayKeys and the call args. Shared by ToolCallCard and
 *  SubAgentCard so a nested tool call renders identically to a top-level one. */
export function toolDisplayLabel(name: string, args: any): string {
  const keys = toolMeta[name]?.displayKeys;
  if (!keys) return "";
  const a = (args ?? {}) as Record<string, unknown>;
  return keys.map((k) => String(a[k] ?? "")).filter(Boolean).join(" ");
}

function decodeBuffer(buf: Buffer): string {
  const utf8 = buf.toString("utf-8");
  if (!/[^\x00-\x7F]/.test(utf8)) return utf8;
  if (!utf8.includes("\ufffd")) return utf8;
  try { return iconv.decode(buf, "gbk"); } catch { return utf8; }
}

// `findGitBash` lives in `@/services/shell.js` (imported above); shared
// with live2d.ts which needs the same Windows shell probe.

// ── Bash execution ──
// Async streaming, timeout-bound, output-capped, abort-aware. Background
// tasks live in a session-scoped registry and are polled / killed via the
// `bashOutput` tool.

const BASH_OUTPUT_CAP = 30 * 1024;
const BASH_BG_OUTPUT_CAP = 1024 * 1024;
const BASH_TIMEOUT_DEFAULT = 120_000;
const BASH_TIMEOUT_MAX = 600_000;
const BASH_BG_TTL_MS = 60 * 60 * 1000;
const BASH_KILL_GRACE_MS = 5_000;

interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  /** True iff WE explicitly killed the process. */
  interrupted: boolean;
}

// Tilde expansion at the JS layer — Windows shells don't honour `~`.
// Boundary chars cover every token-start bash recognises.
function expandHome(input: string): string {
  const home = (process.env.USERPROFILE || process.env.HOME || "").replace(/\\/g, "/");
  if (!home) return input;
  return input.replace(/(^|[\s;&|"'()<>=`,:])~(?!\w)/g, (_, pre) => `${pre}${home}`);
}

// (command, shell, cwd) triple for spawn(). Windows Git-Bash-or-cmd.exe
// fallback lives here; `findGitBash` is imported from `@/services/shell.js`.
function buildSpawnArgs(command: string, cwd?: string): { finalCmd: string; shell: string | true; cwd?: string } {
  const isWin = process.platform === "win32";
  const bashPath = isWin ? findGitBash() : undefined;
  const finalCmd = isWin && bashPath ? command : (isWin ? `chcp 65001 > nul && ${expandHome(command)}` : expandHome(command));
  return { finalCmd, shell: bashPath ?? true, cwd: cwd ? expandHome(cwd) : undefined };
}

// Line-aware truncation: keep head + tail, drop the middle on a line
// boundary. `bytesSeen` is the raw byte count from the producer; the
// function operates on decoded text so `omitted` is in chars.
function truncateLineAware(text: string, bytesSeen: number, cap: number): string {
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
interface BgTask {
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

function bgTasksFor(sessionId: string): Map<string, BgTask> {
  let m = bgTasksBySession.get(sessionId);
  if (!m) { m = new Map(); bgTasksBySession.set(sessionId, m); }
  return m;
}

// SIGTERM, with SIGKILL escalation after BASH_KILL_GRACE_MS. Idempotent —
// re-invocations clear any pending SIGKILL timer before scheduling a fresh
// one, so timeout+abort races don't stack timers (review finding #6).
function killWithGrace(child: ChildProcess, timers: { sigkill?: NodeJS.Timeout }) {
  child.kill("SIGTERM");
  if (timers.sigkill) clearTimeout(timers.sigkill);
  timers.sigkill = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, BASH_KILL_GRACE_MS);
  timers.sigkill.unref();
}

// Decode-and-truncate one stream. `drain.bytesSeen` is the raw byte count
// (post-cap the retained `chunks` may be smaller) so the cap check uses
// `bytesSeen` and the truncation marker reports `bytesSeen` too. The
// truncation function operates on decoded chars — keeping byte/char usage
// consistent across the pipeline (review finding #2).
function decodeStream(
  drain: { chunks: Buffer[]; bytesSeen: number },
  cap: number,
): string {
  const text = decodeBuffer(Buffer.concat(drain.chunks));
  return drain.bytesSeen > cap ? truncateLineAware(text, drain.bytesSeen, cap) : text;
}

// Background task service. Caller (bashTool) hands off commands, gets a
// task id back. The internal Promise never resolves to the tool — the tool
// returns immediately. `bash_status` queries `getBgTask(id, sessionId)` later.
function spawnBackground(
  commands: string[],
  description: string | undefined,
  sessionId: string,
  cwd: string | undefined,
): string {
  // 16 hex chars = 64 bits of entropy — birthday collision at ~4 billion
  // ids. Long-running sessions that fire >65k background tasks (e.g.
  // cron-driven dev loops) used to hit the old 32-bit cap.
  const id = `bash_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  // Join the command batch with `&&` separators so a non-zero exit in any
  // command short-circuits the rest. Foreground does the same thing
  // manually so it can label each block; background is one shell process.
  const joined = commands.join(" && ");
  const args = buildSpawnArgs(joined, cwd);
  const child = spawn(args.finalCmd, { shell: args.shell, windowsVerbatimArguments: false, cwd: args.cwd });
  const entry: BgTask = {
    sessionId, commands, description,
    child,
    promise: undefined as any, // assigned below
    stdout: [], stderr: [],
    stdoutSeen: 0, stderrSeen: 0,
    startedAt: Date.now(),
    done: false,
    killedByUs: false,
  };
  // drainWithCap tracks bytesSeen AND bytesRetained internally; entry
  // reads those off the returned DrainResult instead of double-counting.
  const stdoutDrain = drainWithCap(
    child.stdout, BASH_BG_OUTPUT_CAP,
    (delta) => { entry.stdoutSeen += delta; },
    // Stream every chunk to the bus so the WS bridge / live2d frontend can
    // surface live output without waiting for the LLM to poll bash_status.
    (chunk) => bus.emit(EVENTS.BG_TASK_OUTPUT, {
      sessionId, id, stream: "stdout" as const, data: chunk.toString("utf-8"), bytesSeen: entry.stdoutSeen,
    }),
  );
  const stderrDrain = drainWithCap(
    child.stderr, BASH_BG_OUTPUT_CAP,
    (delta) => { entry.stderrSeen += delta; },
    (chunk) => bus.emit(EVENTS.BG_TASK_OUTPUT, {
      sessionId, id, stream: "stderr" as const, data: chunk.toString("utf-8"), bytesSeen: entry.stderrSeen,
    }),
  );
  entry.stdout = stdoutDrain.chunks;
  entry.stderr = stderrDrain.chunks;

  // Single `settle` closure used by BOTH close and error handlers —
  // GC schedules from here so both paths clean up.
  const scheduleGc = () =>
    setTimeout(() => bgTasksFor(sessionId).delete(id), BASH_BG_TTL_MS).unref();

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
        // `interrupted` only when WE killed the process via bash_status —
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

// Service-method facade for bashOutput — keeps the tool from poking
// module state directly (review finding #8).
function getBgTask(id: string, sessionId: string): BgTask | null {
  return bgTasksFor(sessionId).get(id) ?? null;
}

function killBgTask(id: string, sessionId: string): { ok: boolean; alreadyDone: boolean } {
  const entry = bgTasksFor(sessionId).get(id);
  if (!entry) return { ok: false, alreadyDone: false };
  if (entry.done) return { ok: false, alreadyDone: true };
  entry.killedByUs = true;
  // Reuse the SIGTERM → SIGKILL grace helper so semantics stay aligned
  // with foreground kill (one timer per call, no stacking).
  killWithGrace(entry.child, {});
  return { ok: true, alreadyDone: false };
}

async function runShell(
  command: string,
  opts: { timeoutMs: number; signal?: AbortSignal; cwd?: string },
): Promise<ShellResult> {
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

const bashSchema = z.object({
  command: z
    .string()
    .describe(
      "The shell command to execute. Can include pipes / redirects / chaining operators " +
        "(e.g. `cd dir && build && test`). Must be self-contained. " +
        "`~` expands to the user's home directory on every platform. " +
        "Avoid interactive or long-running commands unless you set `run_in_background`. " +
        "For scheduling use cron_add, not bash with sleep.",
    ),
  timeout: z
    .number()
    .int()
    .min(1000)
    .max(BASH_TIMEOUT_MAX)
    .optional()
    .describe(
      `Maximum execution time in milliseconds before SIGTERM. ` +
        `Defaults to ${BASH_TIMEOUT_DEFAULT / 1000}s, max ${BASH_TIMEOUT_MAX / 1000}s. ` +
        "Ignored when `run_in_background: true`.",
    ),
  description: z
    .string()
    .optional()
    .describe("Short label describing what the command does. Surfaced in the UI."),
  cwd: z
    .string()
    .optional()
    .describe("Working directory for the command. `~` is expanded. Defaults to the process cwd."),
  run_in_background: z
    .boolean()
    .optional()
    .describe(
      "If true, spawn the command detached and return a task id immediately. " +
        "Output streams live via the `bg:task:output` event (consumed by the WS bridge → frontend); " +
        "use `bash_status(id='<id>')` to poll, action='kill' to terminate. " +
        "Use this for long-running processes (dev servers, watchers, daemons) that would otherwise block the agent.",
    ),
});

export const bashTool = ToolMeta({ displayKeys: ["command"], timing: true })(lcTool(
  async (args: z.infer<typeof bashSchema>, config?: any) => {
    const command = args.command.trim();
    if (!command) return "(empty command)";
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;

    try {
      if (args.run_in_background) {
        const id = spawnBackground([command], args.description, sid, args.cwd);
        return `[BACKGROUND] Task started\n` +
          `id: ${id}\n` +
          `sessionId: ${sid}\n` +
          `command: ${command}\n` +
          (args.description ? `description: ${args.description}\n` : "") +
          `cwd: ${args.cwd ? expandHome(args.cwd) : process.cwd()}\n` +
          `Output streams live via bg:task:output; use bash_status(id='${id}') to poll, action='kill' to terminate.`;
      }

      const signal = config?.signal as AbortSignal | undefined;
      const timeoutMs = args.timeout ?? BASH_TIMEOUT_DEFAULT;
      const result = await runShell(command, { timeoutMs, signal, cwd: args.cwd });
      const parts = [result.stdout, result.stderr].filter(Boolean);
      const meta: string[] = [];
      if (result.exitCode !== 0) meta.push(`exit code: ${result.exitCode}`);
      if (result.signal) meta.push(`signal: ${result.signal}`);
      if (result.interrupted) meta.push("interrupted: true");
      const body = parts.join("\n") + (meta.length ? `\n[${meta.join(", ")}]` : "");
      return body || "(no output)";
    } catch (err) {
      console.error(`[bash] unexpected error: ${(err as Error).message}`);
      return `Tool error: ${(err as Error).message}`;
    }
  },
  {
    name: "bash",
    description:
      "Execute a shell command in the workspace. Async and non-blocking — the event loop stays " +
      "responsive while the command runs, so other tools (browser, MCP, file ops) remain usable in parallel.\n\n" +
      "Output: stdout and stderr are returned verbatim, decoded as UTF-8 (GBK fallback for Windows code-page " +
      "output). Each stream is capped at 30KB; if exceeded, output is truncated **line-aware** (head + tail kept, " +
      "middle replaced with `[... N bytes / M lines omitted ...]`) and a final `[truncated: …]` marker is appended. " +
      "Non-zero exits are surfaced as `[exit code: N]`; " +
      "signal-terminated exits add `[signal: SIGTERM, interrupted: true]`.\n\n" +
      "Timeout: defaults to 120s, capped at 600s. On timeout the process is SIGTERM'd; a 5s grace passes before " +
      "SIGKILL escalation. If the runtime provides an abort signal (client disconnect, agent cancel), the process " +
      "is killed the same way. Timeout is ignored when `run_in_background: true`.\n\n" +
      "run_in_background: when true, the command is spawned detached and the tool returns a task id immediately. " +
      "Output streams live via the `bg:task:output` event (consumed by the WS bridge → frontend); " +
      "use `bash_status(id='<id>')` to poll, action='kill' to terminate. Use this for long-running processes " +
      "(dev servers, watchers, daemons) that would otherwise block the agent. Background output is capped at " +
      "1MB/stream and retained for 1h after completion.\n\n" +
      "Paths: tilde (`~`) at a token boundary expands to the user's home directory on every platform — works " +
      "in both Git Bash and the cmd.exe fallback. `cwd` also accepts `~`. Prefer absolute paths; `cd` chains compound, " +
      "so do it in one command.\n\n" +
      "Shell selection: Windows uses Git Bash (`Program Files\\Git\\bin\\bash.exe`) when available so POSIX tools " +
      "(`rm`, `cp`, `mkdir`, `unzip`, `sed`) work as the LLM expects. If Git Bash is missing, falls back to " +
      "cmd.exe with `chcp 65001` for UTF-8 output.\n\n" +
      "Do NOT use for reading/writing files — prefer the read/write/update tools. " +
      "Do NOT use for scheduling, waiting, or recurring tasks — use cron_add. " +
      "Commands requiring interactive input (ssh, vim, sudo) hang until the timeout fires (or indefinitely in background mode).",
    schema: bashSchema,
  },
));

// --- bash_status: poll / kill background bash tasks ---
const bashStatusSchema = z.object({
  id: z
    .string()
    .describe("Background task id returned by `bash` with `run_in_background: true`."),
  action: z
    .enum(["output", "kill", "is_running"])
    .default("output")
    .describe(
      "'output' returns current stdout/stderr and status; " +
      "'kill' terminates the task (no-op if already finished); " +
      "'is_running' returns 'true' or 'false'.",
    ),
});

export const bashOutputTool = ToolMeta({ displayKeys: ["id", "action"], readOnly: true })(lcTool(
  async ({ id, action }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const entry = getBgTask(id, sid);
    if (!entry) {
      // Don't distinguish "never existed" from "GC'd after TTL" / wrong
      // session — same operational consequence for the caller.
      return `No such background task: ${id}`;
    }

    if (action === "is_running") {
      return entry.done ? "false" : "true";
    }

    if (action === "kill") {
      const { ok, alreadyDone } = killBgTask(id, sid);
      if (alreadyDone) {
        const r = entry.result;
        return `Task ${id} already finished (exit code: ${r?.exitCode ?? "?"}${r?.signal ? `, signal: ${r.signal}` : ""}${r?.interrupted ? ", interrupted" : ""}). Nothing to kill.`;
      }
      return ok
        ? `Kill signal sent to task ${id}. Re-check with action='is_running' or 'output'.`
        : `Task ${id} could not be killed.`;
    }

    // action === "output" — concat retained chunks + decode (Buffer.concat
    // is O(n) per poll; a long-running chatty task could re-decode megabytes
    // on each status read. Acceptable for the LLM's poll cadence.)
    const stdout = decodeBuffer(Buffer.concat(entry.stdout));
    const stderr = decodeBuffer(Buffer.concat(entry.stderr));
    const r = entry.result;
    const stdoutRetained = entry.stdout.reduce((n, b) => n + b.length, 0);
    const stderrRetained = entry.stderr.reduce((n, b) => n + b.length, 0);
    const cmdSummary = entry.commands.length === 1
      ? entry.commands[0]
      : `${entry.commands.length} commands`;
    const statusLine = entry.done
      ? `[done | exit code: ${r?.exitCode ?? "?"}${r?.signal ? `, signal: ${r.signal}` : ""}${r?.interrupted ? ", interrupted" : ""} | command: ${cmdSummary} | ${entry.stdoutSeen} bytes stdout (${stdoutRetained} retained past cap), ${entry.stderrSeen} bytes stderr (${stderrRetained} retained past cap)]`
      : `[running | command: ${cmdSummary} | ${entry.stdoutSeen} bytes stdout (${stdoutRetained} retained past cap), ${entry.stderrSeen} bytes stderr so far]`;
    return `${statusLine}\n--- stdout ---\n${stdout || "(empty)"}\n--- stderr ---\n${stderr || "(empty)"}`;
  },
  {
    name: "bashOutput",
    description:
      "Poll or kill a background task started by `bash` with `run_in_background: true`. " +
      "Three actions: 'output' (default) returns current stdout/stderr and a status header; " +
      "'kill' terminates the task with SIGTERM (5s SIGKILL escalation); " +
      "'is_running' returns a plain 'true'/'false'. Tasks are retained for 1h after completion; " +
      "after that the id is GC'd and this tool returns 'No such background task'.",
    schema: bashStatusSchema,
  },
));

// --- unified read tool: full / line-range / size ---
// Row-based only. Byte-range reads were removed — the LLM thinks in lines.
const readSchema = z.object({
  path: z.string().describe("Absolute or relative path to the file to read."),
  startLine: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Zero-based line index to start reading from. Must be paired with lines for line-range mode."),
  lines: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Maximum number of lines to read. Must be paired with startLine for line-range mode."),
  size: z
    .boolean()
    .optional()
    .describe("If true, return only the file size in bytes without reading any content."),
});

export const readTool = ToolMeta({ displayKeys: ["path"], readOnly: true })(lcTool(
  async (args: z.infer<typeof readSchema>, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    if (args.size) return `${getFileSize(args.path)} bytes`;

    // line mode
    if (args.startLine !== undefined) {
      const r = readFile(args.path, sid, { startLine: args.startLine, lines: args.lines }) as ReadLinesResult;
      // Empty file: bail early with a single, unambiguous line so the LLM
      // doesn't try to parse a header like `lines 0..-1 of 0`.
      if (r.totalLines === 0) return `--- ${args.path} is empty ---`;
      const start = args.startLine ?? 0;
      const end = start + r.lines.length;
      // Fixed-width line numbers + pipe separator: the pipe char almost
      // never appears at column 8 in real code, so it won't be confused
      // with TS type annotations, dict literals, or `1: foo` Python/Go
      // snippets the way the old `${n}: ${l}` prefix was.
      const numbered = r.lines.map((l, i) => `${String(start + i).padStart(7)}| ${l}`).join("\n");
      return `--- ${args.path} lines ${start}..${end - 1} of ${r.totalLines} ---\n` +
                `${numbered || "(empty)"}\n` +
                `--- ${r.lines.length} returned${r.hasMore ? ` | more: startLine=${end}` : " | end"}`;
    }
    // full read
    try {
      return readFile(args.path, sid) as string;
    } catch { return "Not found: " + args.path; }
  },
  {
    name: "read",
    description:
      "Read the contents of a file from the workspace. Supports two reading modes: " +
      "(1) Line-range read — read starting from a 0-based line index for a specified number of lines. " +
      "Prefer this mode for any non-trivial file; the returned line numbers are the ONLY safe source of truth for subsequent `write` startLine values, " +
      "because line indices drift after every edit and any cached/guessed number risks misalignment.\n" +
      "(2) Full read — read the entire file at once (default when startLine is omitted). " +
      "Also supports size-only mode to check file size without reading content. " +
      "Binary files are returned as UTF-8 text; non-UTF-8 content is automatically decoded (GBK fallback). " +
      "Use this tool to inspect file contents, investigate errors, review code, or check configuration. " +
      "Returns line numbers for line-mode reads and includes a summary footer with total lines and whether more content is available.\n\n" +
      "Append-to-end-of-file recipe: after a read, the footer's `lines 0..N-1 of M` gives you `M` (totalLines). " +
      "To append, call `write(path, content, startLine=M, lines=0)` — never use full-overwrite mode to 'append'.\n\n" +
      "No tool-level caps: line-mode returns every requested line, full-mode returns the whole file. " +
      "Pagination via `more: startLine=N` still works. Use `size: true` first if the file's size is unknown.",
    schema: readSchema,
  },
));

// --- write tool: whole-file create / overwrite ---
const writeSchema = z.object({
  path: z
    .string()
    .describe("Absolute or relative path to the file to write. Parent directories are created automatically if missing."),
  content: z
    .string()
    .describe("The full text content to write, replacing the entire file. Use empty string to clear it."),
  noGit: z
    .boolean()
    .optional()
    .describe("If true, skip automatic git commit for this write. Use for temporary or intermediate files."),
});

export const writeTool = ToolMeta({ displayKeys: ["path"], showDiff: true, mutates: true })(lcTool(
  async ({ path, content, noGit }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const opts = noGit ? { noGit: true } : undefined;
    const result = await writeFile(path, content, sid, opts);
    const snapPart = result.snapshotVersion !== undefined
      ? `snapshot: v${result.snapshotVersion} (sha1=${result.snapshotHash?.slice(0, 8)})`
      : "snapshot: skipped (noGit)";
    return `[WRITE OK] ${path}\n` +
      `mode: overwrite\n` +
      `lines: ${result.oldTotalLines} → ${result.newTotalLines} | bytes: ${result.contentBytes}\n` +
      `${snapPart}\n\n` +
      result.diff;
  },
  {
    name: "write",
    description:
      "Write content to a file, replacing the entire file. Use this to create a new file or " +
      "replace an existing file in full. For surgical edits to specific lines (insert or replace), " +
      "use the `update` tool. Do NOT use this to 'append' to an existing file — it wipes the file first.\n\n" +
      "Each write is saved as a versioned snapshot for rollback unless `noGit` is set. " +
      "Parent directories are created as needed. " +
      "Line endings: emit each line of `content` with a trailing `\\n` (LF); for CRLF files (Windows) " +
      "the tool normalizes your output to match the file's existing ending.\n\n" +
      "No output cap — `content` lands on disk verbatim.",
    schema: writeSchema,
  },
));

// --- update tool: line-range insert / replace ---
// lines=0 → pure insert at startLine (the way to append).
// lines>=1 → replace [startLine, startLine+lines) with `content`.
const updateSchema = z.object({
  path: z
    .string()
    .describe("Absolute or relative path to the file to update. File must already exist."),
  content: z
    .string()
    .describe("The new text content. In replace mode (lines >= 1), replaces the existing lines. In insert mode (lines = 0), is spliced in at startLine without removing anything."),
  startLine: z
    .number()
    .int()
    .min(0)
    // Cap matches the largest sane single-edit target. Pure insert
    // (lines=0) lets startLine exceed oldTotalLines (EOF append), but
    // values above this bound are almost certainly stale-line-number
    // bugs — without an upper bound, writeFile's bounds-check is
    // bypassed for inserts and stale starts silently land at EOF
    // (review finding #3).
    .max(1_000_000)
    .describe("0-based line index where the edit begins. Must be ≤ 1,000,000 — higher values indicate stale line numbers; re-read the file first."),
  lines: z
    .number()
    .int()
    .min(0)
    .describe("Number of existing lines to replace. lines = 0 → pure insert at startLine (this is how you append). lines >= 1 → replace [startLine, startLine+lines) with `content`."),
  noGit: z
    .boolean()
    .optional()
    .describe("If true, skip automatic git commit for this update. Use for temporary or intermediate files."),
});

export const updateTool = ToolMeta({ displayKeys: ["path"], showDiff: true, mutates: true })(lcTool(
  async ({ path, content, startLine, lines, noGit }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const mode = lines === 0 ? "insert" : "replace";
    const opts: { startLine: number; lines: number; noGit?: boolean } = { startLine, lines };
    if (noGit) opts.noGit = true;
    const result = await writeFile(path, content, sid, opts);
    const snapPart = result.snapshotVersion !== undefined
      ? `snapshot: v${result.snapshotVersion} (sha1=${result.snapshotHash?.slice(0, 8)})`
      : "snapshot: skipped (noGit)";
    return `[UPDATE OK] ${path}\n` +
      `mode: ${mode} | startLine=${startLine} | lines=${lines}\n` +
      `lines: ${result.oldTotalLines} → ${result.newTotalLines} | bytes: ${result.contentBytes}\n` +
      `${snapPart}\n` +
      `next-edit reminder: line indices drift after every edit — call \`read\` again before any subsequent \`update\` on this file.\n\n` +
      result.diff;
  },
  {
    name: "update",
    description:
      "Edit a file by replacing or inserting specific lines. The file MUST already exist — " +
      "to create a new file, use `write` instead.\n\n" +
      "Two modes, distinguished by `lines`:\n" +
      "• lines = 0 → insert `content` at `startLine` without removing any existing lines. " +
      "This is how you append: read totalLines first, then update(path, content, startLine=totalLines, lines=0).\n" +
      "• lines >= 1 → replace existing lines [startLine, startLine+lines) with `content`. " +
      "Use this for surgical edits. To delete lines, pass content=\"\" — the original line terminator is preserved.\n\n" +
      "Workflow for editing an existing file:\n" +
      "1. Call `read` (line-mode) to refresh line numbers — line indices drift after every edit.\n" +
      "2. Call `update` with the matching startLine/lines.\n" +
      "3. Optionally call `read` again to verify.\n\n" +
      "Line endings: emit each line of `content` with a trailing `\\n` (LF); for CRLF files the tool normalizes to match. " +
      "Auto-terminator: if `content` does not end with `\\n` AND there is more file content after the splice region, " +
      "the tool inserts a matching line terminator so the inserted text doesn't glue onto the next kept line.\n\n" +
      "Each update is saved as a versioned snapshot for rollback unless `noGit` is set.",
    schema: updateSchema,
  },
));

export const findTool = ToolMeta({ displayKeys: ["keyword"], readOnly: true })(lcTool(
  async ({ keyword }: { keyword: string }) => {
    const files = await findFiles(keyword);
    const sep = process.platform === "win32" ? "\\" : "/";
    return files.filter((f: string) => !f.includes(`${sep}.git`)).join("\n") || "No matches";
  },
  {
    name: "find",
    description:
      "Search the workspace for files matching a keyword in their path or name. " +
      "Returns a newline-separated list of matching file paths. " +
      "Git metadata directories (/.git) are excluded from results. " +
      "Use this tool to locate files by name pattern, discover project structure, " +
      "or find relevant source files without knowing the exact path. " +
      "The keyword is matched case-insensitively against file names and directory paths. " +
      "For full-text content search, use bash with grep/rg instead.",
    schema: z.object({
      keyword: z.string().describe("Keyword to match against file names and paths (case-insensitive)."),
    }),
  },
));

// --- memory tools (curated MD notes — always on, like bash/web_search) ---
// Three atomic operations on MEMORY.md / USER.md. No read: content is
// already in the system prompt as a frozen snapshot. Writes notify the
// active external Provider (fireMemoryWrite) for L1 → L4 mirroring.
export const memoryMdAddTool = ToolMeta({ displayKeys: ["target", "content"], riskLevel: "low", mutates: true })(lcTool(
  async ({ target, content }: { target: "memory" | "user"; content: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const { addEntry, dropSnapshot } = await import("@/services/memory-notes.js");
    const { fireMemoryWrite } = await import("@/services/providers/memory-provider-hooks.js");
    const r = addEntry(target, content);
    dropSnapshot(sid);
    if (r.ok) void fireMemoryWrite({ sessionId: sid }, target, content);
    return JSON.stringify(r.ok
      ? { ok: true, target, charCount: r.charCount, charLimit: r.charLimit }
      : { ok: false, error: "limit_exceeded", target, current: r.current, attempted: r.attempted, charLimit: r.charLimit, hint: "merge / drop / rewrite an existing entry to free space, then retry" });
  },
  {
    name: "memory_md_add",
    description:
      "Append a single entry to MEMORY.md (your notes) or USER.md (the user profile). " +
      "Both files are bounded (2200 / 1375 chars); over-cap writes return an error so you decide how to curate. " +
      "Notes are surfaced as a FROZEN SNAPSHOT in your system prompt for the rest of this session.",
    schema: z.object({
      target: z.enum(["memory", "user"]).describe("'memory' = your personal notes; 'user' = the user profile."),
      content: z.string().min(1).describe("The entry to append. Single sentence/paragraph; newlines preserved. Trimmed before length check."),
    }),
  },
));

export const memoryMdReplaceTool = ToolMeta({ displayKeys: ["target", "old_text", "new_text"], riskLevel: "low", mutates: true })(lcTool(
  async ({ target, old_text, new_text }: { target: "memory" | "user"; old_text: string; new_text: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const { replaceEntry, dropSnapshot } = await import("@/services/memory-notes.js");
    const { fireMemoryWrite } = await import("@/services/providers/memory-provider-hooks.js");
    const r = replaceEntry(target, old_text, new_text);
    dropSnapshot(sid);
    if (r.ok) void fireMemoryWrite({ sessionId: sid }, target, new_text);
    return JSON.stringify(r.ok
      ? { ok: true, target, charCount: r.charCount, charLimit: r.charLimit }
      : { ok: false, error: r.reason, target, current: r.current, charLimit: r.charLimit,
          hint: r.reason === "not_found" ? "anchor not present — pick a more specific old_text or use memory_md_add"
              : r.reason === "ambiguous" ? "old_text matched more than once — use a longer anchor"
              : "replacement would push the file over its cap — shorten new_text or drop another entry first" });
  },
  {
    name: "memory_md_replace",
    description:
      "Replace a substring in MEMORY.md or USER.md. Match is exact-substring, first-occurrence only; ambiguous matches return an error. " +
      "Replacement is also subject to the file's char cap.",
    schema: z.object({
      target: z.enum(["memory", "user"]).describe("Which bounded file to mutate."),
      old_text: z.string().min(1).describe("Exact substring to replace. Must occur exactly once in the file."),
      new_text: z.string().min(1).describe("Replacement text. Trimmed before length check."),
    }),
  },
));

export const memoryMdRemoveTool = ToolMeta({ displayKeys: ["target", "old_text"], riskLevel: "low", mutates: true })(lcTool(
  async ({ target, old_text }: { target: "memory" | "user"; old_text: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const { removeEntry, dropSnapshot } = await import("@/services/memory-notes.js");
    const r = removeEntry(target, old_text);
    dropSnapshot(sid);
    return JSON.stringify(r.ok
      ? { ok: true, target, charCount: r.charCount, charLimit: r.charLimit }
      : { ok: false, error: r.reason, target, current: r.current, charLimit: r.charLimit,
          hint: r.reason === "not_found" ? "anchor not present in the file"
              : "old_text matched more than once — use a longer anchor" });
  },
  {
    name: "memory_md_remove",
    description:
      "Remove a substring entry from MEMORY.md or USER.md (including its surrounding `§` separator). " +
      "Same exact-substring, first-occurrence match contract as memory_md_replace.",
    schema: z.object({
      target: z.enum(["memory", "user"]).describe("Which bounded file to mutate."),
      old_text: z.string().min(1).describe("Exact substring to remove. Must occur exactly once in the file."),
    }),
  },
));


// --- cron tool ---
export const cronAddTool = ToolMeta({ displayKeys: ["name", "cron"], mutates: true })(lcTool(
  async ({ name, cron, task, runOnce }: { name: string; cron: string; task: string; runOnce?: boolean }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const { addCronJob } = await import("@/services/cron.js");
    const id = await addCronJob(name, cron, task, sid, { runOnce });
    const now = new Date().toISOString();
    return `Cron job created — id: ${id} | name: ${name} | schedule: ${cron} | created: ${now}` + (runOnce ? " | one-shot" : "");
  },
  {
    name: "cron_add",
    description:
      "Schedule a recurring or one-shot task using a cron expression. " +
      "The task is a natural language prompt that the agent will execute at each scheduled interval. " +
      "Jobs are persisted and survive process restarts. " +
      "Supports standard 5-field cron syntax (minute, hour, day-of-month, month, day-of-week). " +
      "Set runOnce to true for one-shot tasks that are automatically deleted after their first execution. " +
      "Use this tool for periodic checks (e.g., daily health monitoring, hourly data refresh), " +
      "scheduled notifications, deferred one-off tasks, or any time-based automation. " +
      "Each job is scoped to the current session. Returns a unique job ID for tracking and cancellation.",
    schema: z.object({
      name: z
        .string()
        .describe("A unique, human-readable name for the cron job. Used for identification in logs and management."),
      cron: z
        .string()
        .describe(
          "Standard 5-field cron expression. Format: minute hour day-of-month month day-of-week. " +
            "Examples: '0 9 * * *' (daily at 9:00 AM), '*/5 * * * *' (every 5 minutes), " +
            "'0 0 1 * *' (midnight on the first of each month). " +
            "Day-of-week: 0-6 (Sunday=0). Supports */step, ranges (1-5), and lists (1,3,5).",
        ),
      task: z
        .string()
        .describe(
          "The natural language prompt for the agent to execute at each interval. " +
            "Describe what the agent should do as you would in a conversation. " +
            "For example: 'Check the /logs directory for any error files created in the last hour and summarize findings'.",
        ),
      runOnce: z
        .boolean()
        .optional()
        .describe(
          "If true, the job is automatically deleted after its first successful execution. " +
            "Useful for deferred one-off tasks. Defaults to false (recurring).",
        ),
    }),
  },
));


// --- skills tool ---
export const skillTool = ToolMeta({ displayKeys: ["name"], readOnly: true })(lcTool(
  async ({ name }: { name: string }) => {
    const { load, list } = await import("@/services/skill.js");
    const prompt = await load(name);
    if (!prompt) {
      const installed = await list();
      return `Skill "${name}" not found. Available: ${installed.map((s: any) => s.name).join(", ") || "(none)"}`;
    }
    return prompt;
  },
  {
    name: "skill",
    description:
      "Load an installed skill's full content into the current conversation context. " +
      "Returns the complete SKILL.md prompt for the named skill, giving the agent access to its " +
      "specialized knowledge, workflows, and tool integrations. " +
      "Use this tool when the user asks to use or activate a specific skill, " +
      "or when a task requires capabilities provided by an installed skill. " +
      "If the skill is not found, a list of installed skills is returned.",
    schema: z.object({
      name: z
        .string()
        .describe("The name of the installed skill to load. E.g., 'skill-creator', 'pdf', 'xlsx'."),
    }),
  },
));

// --- task tool ---
export const taskAddTool = ToolMeta({ displayKeys: ["name"], mutates: true })(lcTool(
  async ({ name, description }: { name: string; description: string }, config?: any) => {
    const { createTask } = await import("@/services/task.js");
    // Pass RunnableConfig directly — task service extracts sessionId + threadId
    const task = await createTask(config, name, description);
    const now = new Date().toISOString();
    return `Task created — id: ${task.id} | name: ${task.name} | status: ${task.status} | created: ${now}`;
  },
  {
    name: "task_add",
    description:
      "Create a new task in the task queue for structured work tracking. " +
      "Tasks follow a lifecycle state machine: pending → running → paused → pending (resume), " +
      "or pending → cancelled, or running → completed/failed. " +
      "Each task is automatically scoped to the current session (derived from runtime config) " +
      "and assigned a unique ID for subsequent lifecycle operations. " +
      "Use this tool when the user asks to create a task, schedule work, set up a tracker, " +
      "or organize a unit of work that needs explicit lifecycle management. " +
      "Tasks persist across conversations within the same session and can be listed, " +
      "started, paused, resumed, completed, cancelled, or deleted via the task service. " +
      "Returns a JSON object with the task ID, status (initially 'pending'), and name.",
    schema: z.object({
      name: z
        .string()
        .describe(
          "A concise, human-readable name for the task. " +
            "This serves as the primary identifier in task listings and status reports. " +
            "Be specific and actionable. For example: 'Refactor auth middleware', " +
            "'Add unit tests for UserService', or 'Review PR #42'.",
        ),
      description: z
        .string()
        .describe(
          "Detailed description of what the task involves. " +
            "Use this for requirements, context, or acceptance criteria. " +
            "If the task is simple, repeat the name or leave a short note.",
        ),
    }),
  },
));

// --- subagent tool: spawn a named nested sub-agent (Claude Code "Task" semantics) ---
// The sub-agent runs in the SAME session as the parent (shared context,
// shared tool set, shared abort signal). Cycle detection via the agent
// registry prevents the agent from recursively spawning itself or any
// ancestor — no fixed depth cap, recursion is fine, infinite loops are not.
// If the sub-agent needs clarification, it returns `[needs input: ...]`
// in its final text; the parent LLM sees the marker, calls its own `ask`
// tool, then re-invokes this tool with `previousAnswer` so the sub-agent
// picks up where it left off. (Direct interrupt passthrough across invoke
// boundaries would require LangGraph's interrupt() to bubble, which the
// current architecture doesn't support — the structured return is the
// lazy equivalent.)
//
// Distinct from `task_add` (state-machine task with status, async). `subagent`
// is sync, in-foreground, and tracked in the agent registry so the TUI
// multi-agent panel can list it.
export const subagentTool = ToolMeta({ displayKeys: ["description"] })(lcTool(
  async (
    {
      description,
      name,
      previousAnswer,
    }: { description: string; name?: string; previousAnswer?: string },
    config?: any,
  ) => {
    const { registerAgent, getAgent, setAgentStatus, wouldCreateCycle } = await import("./registry.js");
    const parentSessionId = (config?.configurable?.sessionId as string | undefined) ?? DEFAULT_SESSION;
    const parentName = (config?.configurable?.agentName as string | undefined) ?? "main";

    if (name && wouldCreateCycle(parentName, name)) {
      return `[subagent] refusing to spawn "${name}" — would create a cycle (it is an ancestor of "${parentName}").`;
    }
    const agentName = name ?? `sub-${crypto.randomUUID().slice(0, 6)}`;
    if (getAgent(agentName)) {
      return `[subagent] name "${agentName}" already in use. Pick a different name.`;
    }

    const fullPrompt = previousAnswer
      ? `${description}\n\n[Answer to your previous question: ${previousAnswer}]`
      : description;

    registerAgent({
      name: agentName,
      sessionId: parentSessionId,
      parentName,
      persona: (config?.configurable?.persona as string | undefined) ?? "lucky",
      model: (config?.configurable?.model as string | undefined) ?? "",
      description: description.slice(0, 200),
      status: "running",
    });

    try {
      const { invoke } = await import("./index.js");
      // Loop: each iteration is one LLM turn. Between turns, the sub-agent
      // checks the registry for a `pendingCommand` injected by the TUI's
      // `/command` or the API's POST /agents/:name/messages. This is the
      // "main agent (or user) can direct a running sub-agent mid-run"
      // pattern — cheap, no LangGraph interrupt plumbing. The loop exits
      // when (a) the sub-agent replies with `[needs input: ...]` and we
      // have no queued command, (b) the abort signal fires, or (c) 20
      // turns elapse (YAGNI cap, increase if real workflows need more).
      const { consumeCommand } = await import("./registry.js");
      let prompt = fullPrompt;
      let turn = 0;
      const MAX_TURNS = 20;
      let lastText = "";
      while (turn < MAX_TURNS) {
        turn++;
        const gen = await invoke(prompt, {
          sessionId: parentSessionId,
          streaming: true,
          agentName,
          mode: config?.configurable?.mode,
          signal: config?.signal as AbortSignal | undefined,
        }) as AsyncGenerator<any>;
        const acc: string[] = [];
        for await (const chunk of gen) {
          if (typeof chunk === "string") acc.push(chunk);
          else if (chunk?.type === "token") acc.push(chunk.content ?? "");
          // Honor parent abort: if the abort signal fires mid-stream, the
          // for-await throws, which propagates up and unwinds the loop.
        }
        lastText = acc.join("").slice(0, 4000) || "(no text output)";

        const queued = consumeCommand(agentName);
        if (queued) {
          // Mid-run command: re-invoke with the queued instruction appended.
          // The sub-agent sees its previous reply + the new command in the
          // next prompt, so it can pivot (e.g. "also check X" or "stop, do Y").
          prompt = `${lastText}\n\n[New command from parent/user: ${queued}]`;
          continue;
        }
        break;
      }

      const needsInput = lastText.match(/\[needs input:\s*([^\]]+)\]/);
      if (needsInput) {
        setAgentStatus(agentName, "idle");
        return `[subagent "${agentName}" needs your input]\n\n${needsInput[1].trim()}\n\nRe-invoke this tool with the answer as \`previousAnswer\` to continue.`;
      }
      setAgentStatus(agentName, "done");
      return `[subagent "${agentName}" finished (${turn} turn${turn > 1 ? "s" : ""})]\n${lastText}`;
    } catch (e: any) {
      setAgentStatus(agentName, "failed");
      throw e;
    }
    // Note: agent stays in the registry (status: done/failed) so the TUI
    // can show recently-finished agents in the list. Cleanup happens when
    // the parent's session is reset.
  },
  {
    name: "subagent",
    description:
      "Spawn a NESTED sub-agent that runs in the same session so it can call more sub-agents (recursively, no fixed depth cap) and stream text live under this tool card. " +
      "The sub-agent sees the full conversation history (it shares the parent's session) — pass only what's specific to its task. " +
      "Use it to decompose a large task into focused sub-problems, run parallel research, or delegate side work. " +
      "The parent can abort at any time via the standard Esc key — the abort propagates to the running sub-agent. " +
      "If the sub-agent needs clarification, return `[needs input: <question>]` in your reply; the parent will surface it via the `ask` tool, then re-invoke this with `previousAnswer`.",
    schema: z.object({
      description: z
        .string()
        .describe("The prompt for the sub-agent. It shares the conversation history, so include only what's specific to this sub-task."),
      name: z
        .string()
        .optional()
        .describe("Optional unique name for the sub-agent. Other agents can later reference it via the registry. Auto-generated if omitted."),
      previousAnswer: z
        .string()
        .optional()
        .describe("On a follow-up call, the answer to a `[needs input: ...]` question the sub-agent asked in its previous turn."),
    }),
  },
));

// --- delegate tool: call a registered agent by @[name] ---
// The LLM can also call this when it sees the user reference another agent
// by `@[name]`. Cycle detection via the registry prevents the agent from
// delegating back to itself or any ancestor. The sub-agent's `subagent`
// tool calls would propagate the parentName chain naturally — same
// detection logic.
export const delegateTool = ToolMeta({ displayKeys: ["name"] })(lcTool(
  async ({ name, prompt }: { name: string; prompt: string }, config?: any) => {
    const { getAgent, wouldCreateCycle, setAgentStatus, registerAgent } = await import("./registry.js");
    const target = getAgent(name);
    if (!target) {
      return `[delegate] no agent registered under "@${name}". Use \`/agents\` to list registered agents.`;
    }
    const parentName = (config?.configurable?.agentName as string | undefined) ?? "main";
    if (wouldCreateCycle(parentName, name)) {
      return `[delegate] refusing to delegate to "@${name}" — would create a cycle (it is an ancestor of "@${parentName}").`;
    }
    setAgentStatus(name, "running");
    try {
      const { invoke } = await import("./index.js");
      const gen = await invoke(prompt, {
        sessionId: target.sessionId,
        streaming: true,
        agentName: name,
        mode: config?.configurable?.mode,
        signal: config?.signal as AbortSignal | undefined,
      }) as AsyncGenerator<any>;
      const acc: string[] = [];
      for await (const chunk of gen) {
        if (typeof chunk === "string") acc.push(chunk);
        else if (chunk?.type === "token") acc.push(chunk.content ?? "");
      }
      const text = acc.join("").slice(0, 4000) || "(no output)";
      const needsInput = text.match(/\[needs input:\s*([^\]]+)\]/);
      if (needsInput) {
        setAgentStatus(name, "idle");
        return `[@${name} needs input]\n\n${needsInput[1].trim()}\n\nCall \`delegate(name="${name}", prompt="<answer>")\` to continue.`;
      }
      setAgentStatus(name, "done");
      return `[@${name} replied]\n${text}`;
    } catch (e: any) {
      setAgentStatus(name, "failed");
      throw e;
    }
  },
  {
    name: "delegate",
    description:
      "Call a registered agent by `@[name]` and have it process the prompt in its own session. " +
      "Use this when the user references another agent (e.g. \"ask @researcher about X\") or " +
      "you want to dispatch focused work to a specialized agent. Cycle detection prevents " +
      "an agent from delegating to itself or any of its ancestors. " +
      "If the target needs clarification, its reply contains `[needs input: ...]` — re-invoke with the answer as `prompt`.",
    schema: z.object({
      name: z
        .string()
        .describe("The agent's registered name (without the leading `@`)."),
      prompt: z
        .string()
        .describe("The prompt to send to the target agent. The agent sees its own conversation history."),
    }),
  },
));

// --- plan mode tools (Claude Code parity) -----------------------------
// EnterPlanMode and ExitPlanMode are callable by the LLM so it can
// drive its own plan → execute cycle instead of waiting for the user
// to shift+tab. EnterPlanMode just flips the agent mode; ExitPlanMode
// persists the plan to disk + prompts the user to approve before
// switching back to execution mode.

export const enterPlanModeTool = ToolMeta({ displayKeys: [], riskLevel: "low" })(lcTool(
  async (_args: Record<string, never>, config?: any) => {
    setMode("plan");
    return [
      "Switched to PLAN mode.",
      "Tools are now read-only (read/find/web_search/skill/ask).",
      "Use your next turn to produce a concrete step-by-step plan as your text response.",
      "When the plan is ready, call ExitPlanMode with the plan text to persist it to disk and request user approval.",
    ].join("\n");
  },
  {
    name: "EnterPlanMode",
    description:
      "Enter plan mode (Claude Code parity). Tool set is restricted to read-only operations; " +
      "use your next turn to produce a concrete step-by-step plan as text. Call ExitPlanMode " +
      "with the plan text to persist it and request user approval. Returns a short reminder of " +
      "the rules; the actual mode switch is applied before the next callModel turn.",
    schema: z.object({}),
  },
));

export const exitPlanModeTool = ToolMeta({ displayKeys: ["plan"], riskLevel: "medium" })(lcTool(
  async ({ plan }: { plan: string }, config?: any) => {
    const sessionId: string = config?.configurable?.sessionId ?? DEFAULT_SESSION;
    const dir = join(getLuckyDir(), "sessions", sessionId);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const planFile = join(dir, `plan-${stamp}.md`);
    await mkdirAsync(dir, { recursive: true });
    await writeFileAsync(planFile, plan, "utf-8");
    // Interrupt for user approval. On approve we switch to execution
    // mode (default); on reject we stay in plan mode and the LLM can
    // revise. The approval payload carries the plan path so the
    // renderer / TUI can preview it.
    const choice = interrupt({
      type: "tool_approval",
      approvals: [{
        toolCallId: `exit-plan-${crypto.randomUUID()}`,
        toolName: "ExitPlanMode",
        args: { plan, planFile },
        riskLevel: "medium",
        reason: `Plan written to ${planFile}. Approve to switch to execution mode and start implementing.`,
      }],
    }) as { approved?: boolean; feedback?: string } | undefined;

    if (choice?.approved === false) {
      return `Plan saved at ${planFile} but NOT approved${choice.feedback ? ` — feedback: ${choice.feedback}` : ""}. Stay in plan mode to revise.`;
    }
    setMode("default");
    return `Plan approved and persisted at ${planFile}. Switched to execution mode — proceed with implementation.`;
  },
  {
    name: "ExitPlanMode",
    description:
      "Exit plan mode and present the plan to the user for approval (Claude Code parity). " +
      "Pass the complete plan as `plan`; it is persisted to " +
      "~/.lucky/sessions/<sessionId>/plan-<timestamp>.md and the user is prompted to approve " +
      "or reject. On approval the agent mode switches to `default` so you can implement the plan. " +
      "On rejection you stay in plan mode and may revise.",
    schema: z.object({
      plan: z.string().describe("The complete plan text the user should review."),
    }),
  },
));

// --- ask tool ---
export const askTool = ToolMeta({ displayKeys: ["message"], interactive: InteractiveType.Ask, readOnly: true })(lcTool(
  async ({ message, options, allowCustom }: { message: string; options: string[]; allowCustom?: boolean }) => {
    // Trigger interrupt — user's selection is returned as the tool result
    const choice = interrupt({
      type: "ask",
      message,
      options,
      allowCustom: allowCustom ?? false,
    }) as { selected?: number; custom?: string };

    if (choice?.custom) return choice.custom;
    if (choice?.selected != null) return options[choice.selected] ?? options[0];
    return options[0];
  },
  {
    name: "ask",
    description:
      "Ask the user a question with predefined options. Use this when you need human input before proceeding. " +
      "The 'message' explains what you need. 'options' is a list of choices. " +
      "Set 'allowCustom' to true if the user can provide their own answer. " +
      "Returns the user's selected option text (or custom input). " +
      "Use this for: confirming destructive actions, choosing between approaches, clarifying ambiguous requests.",
    schema: z.object({
      message: z.string().describe("The question or prompt to show the user. Be clear about what you need."),
      options: z.array(z.string()).describe("List of choices for the user. First option is always 'Yes' / 'Approve' style if confirming."),
      allowCustom: z.boolean().optional().describe("If true, the user can type a custom response instead of picking from options."),
    }),
  },
));

// --- web search tool ---
export const webSearchTool = ToolMeta({ displayKeys: ["query"], timing: true, readOnly: true })(lcTool(
  async ({ query, limit }: { query: string; limit?: number }) => {
    try {
      const results = await searchWeb(query, limit);
      if (results.length === 0) return `No results for "${query}".`;
      // Format as a flat list the LLM can quote/cite directly.
      return results
        .map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`)
        .join("\n\n");
    } catch (e: any) {
      // Surface the failure cleanly so the LLM can decide to retry or
      // fall back to other sources.
      return `websearch failed: ${e.message ?? e}`;
    }
  },
  {
    name: "web_search",
    description:
      "Search the public web for current information. Use this when the answer requires " +
      "facts you cannot know from local files or memory (recent events, public docs, lookups " +
      "by topic). Returns the top results as numbered entries with title, URL, and snippet. " +
      "Cite the URL of any fact you repeat back to the user. Do NOT use this for code-search " +
      "inside the workspace — use the `find` / `bash` / `read` tools instead.",
    schema: z.object({
      query: z
        .string()
        .describe(
          "The search query. Use concrete nouns and named entities; " +
            "for multi-part questions prefer one focused query per call over a vague compound.",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Maximum number of results to return. Defaults to 8."),
    }),
  },
));

/** Persist edits to the current session's persona.json. Resolves the
 *  persona from `configurable.sessionId` so unattended invocations (cron
 *  / task) still target the right file. Any of the editable fields can
 *  be omitted — the tool merges over the on-disk persona and writes the
 *  result back. `id` is always preserved (the LLM cannot rename files
 *  by accident). */
const editPersonaSchema = z
  .object({
    name: z.string().min(1).optional(),
    character: z.string().min(1).optional(),
    traits: z.array(z.string()).optional(),
    voice: z.string().optional(),
    emotionVector: z.array(z.string()).optional(),
  })
  .refine(
    (p) => Object.values(p).some((v) => v !== undefined),
    { message: "At least one field must be provided" },
  );

export const editPersonaTool = ToolMeta({ displayKeys: ["name"], mutates: true })(lcTool(
  async (patch, config) => {
    const sid = (config?.configurable?.sessionId as string | undefined) ?? DEFAULT_SESSION;
    // Resolve the active persona's id from the session. If the session
    // has no persona attached, fail — this tool is for editing the
    // *current* persona, not for bootstrapping a missing one. (The
    // persona service initialises a default on first run; if it's
    // missing at this point something's wrong upstream.)
    const personaId = (await getSessionPersona(sid))?.id;
    if (!personaId) {
      return `Error: no persona is attached to session "${sid}". ` +
        `Nothing to edit.`;
    }
    const current = getPersona(personaId);
    if (!current) {
      return `Error: persona "${personaId}" is attached to session "${sid}" ` +
        `but has no on-disk file. Nothing to edit.`;
    }
    // Build the updated persona explicitly. `id` is always preserved
    // (the LLM cannot move the file to a different directory by passing
    // `id` in the patch — the schema doesn't expose `id` as a writable
    // field). Spread + override would work in plain JS but trips a
    // confusing TypeScript inference around the schema's optional fields.
    const updated: Persona = {
      id: personaId,
      name: patch.name ?? current.name,
      character: patch.character ?? current.character,
      traits: patch.traits ?? current.traits,
      voice: patch.voice ?? current.voice,
      emotionVector: patch.emotionVector ?? current.emotionVector,
      live2d_model: current.live2d_model,
      live2d_config: current.live2d_config,
    };
    writePersona(updated);
    const changed = Object.keys(patch).join(", ");
    return `Persona "${personaId}" updated. Changed: ${changed}.`;
  },
  {
    name: "edit_persona",
    description:
      "Edit the current persona's character definition in place. Any " +
      "field you omit is left untouched. Use this when the user asks to " +
      "change how the persona behaves, talks, or feels — e.g. 'be more " +
      "formal', 'add a new catchphrase', 'remember that I prefer X'. " +
      "Changes are persisted to disk and survive restarts. The persona's " +
      "live2d_config (expressions, click actions) is managed separately " +
      "and cannot be changed from this tool. Errors out if no persona is " +
      "attached to the active session — this tool is for editing, not " +
      "bootstrapping.",
    schema: editPersonaSchema,
  },
));

// ── session_search (Session Archive cold recall) ───────────────
//
// Full-text search the persisted conversation archive (FTS5-indexed
// checkpoints.db). NOT the same as memory_search (which hits the
// mem0 vector store for curated facts). session_search returns raw
// transcript hits — use it when the user references a past conversation
// by topic, phrase, or partial quote and the current checkpoint doesn't
// have what you need.
//
// Cold recall: results come from disk, NOT the in-memory hot path,
// so they don't bloat the system prompt. The agent decides which
// hits to fetch explicitly via this tool — opt-in only.
const sessionSearchTool = ToolMeta({ displayKeys: ["query"], readOnly: true })(lcTool(
  async ({ query, sessions, roles, limit }: { query: string; sessions?: string[]; roles?: string[]; limit?: number }, config?: any) => {
    try {
      const { searchFts } = await import("@/agents/checkpoint.js");
      const sid = config?.configurable?.sessionId;
      // Default to the active session — searching across every session
      // by default is rarely what the user wants. Pass an explicit
      // `sessions` list for cross-session queries.
      const threadIds = sessions ?? (sid ? [sid] : undefined);
      const hits = searchFts({
        query,
        threadIds,
        roles,
        limit: limit ?? 10,
      });
      if (hits.length === 0) return `No matches for "${query}".`;
      // Format: one line per hit, newest first. Snippets bounded at 120
      // chars to keep the LLM's parse cost predictable on long
      // archives.
      return hits.map((h, i) => {
        const ts = new Date(h.created_at).toISOString().slice(0, 19).replace("T", " ");
        const snip = h.snippet.length > 120 ? h.snippet.slice(0, 120) + "..." : h.snippet;
        return `[${i + 1}] ${ts} ${h.role} (${h.thread_id}): ${snip}`;
      }).join("\n");
    } catch (e) {
      return `session_search error: ${(e as Error).message}`;
    }
  },
  {
    name: "session_search",
    description:
      "Full-text search the archived conversation history across one or more sessions. " +
      "Use this when the user references a past conversation by topic, phrase, or partial quote " +
      "and the current checkpoint doesn't carry the relevant context. " +
      "Returns up to N hits with timestamp + role + snippet + session id. " +
      "Unlike memory_search (which hits the semantic mem0 store for curated facts), " +
      "session_search is a verbatim transcript lookup — fast, exact, and cold. " +
      "Filter by `sessions` (comma-separated session ids, default 'main') or `roles` " +
      "(comma-separated: humanmessage / aimessage / systemmessage / toolmessage).",
    schema: z.object({
      query: z.string().describe("Full-text search query. Tokens are prefix-matched (so 'lucky' matches 'luckyChar')."),
      sessions: z.array(z.string()).optional().describe("Session ids to search. Defaults to the active session. Pass multiple for cross-session search."),
      roles: z.array(z.string()).optional().describe("Filter by role: humanmessage / aimessage / systemmessage / toolmessage."),
      limit: z.number().int().positive().max(50).optional().describe("Max hits to return (default 10)."),
    }),
  },
));

export const tools: StructuredTool[] = [bashTool, bashOutputTool, readTool, writeTool, updateTool, findTool, memoryMdAddTool, memoryMdReplaceTool, memoryMdRemoveTool, sessionSearchTool, cronAddTool, taskAddTool, subagentTool, delegateTool, skillTool, askTool, webSearchTool, editPersonaTool, enterPlanModeTool, exitPlanModeTool];

/** Wrap a frontend-supplied tool schema (no backend impl) as a passthrough
 *  StructuredTool. The schema is exposed to the LLM via bindTools so it can
 *  emit valid tool_calls; the body returns a stub so the custom tools node
 *  can "execute" the call without crashing on unknown tools and the LLM
 *  gets a sensible tool result to continue. The real effect runs
 *  client-side — the frontend's SSE handler reacts to tool_start and does
 *  the actual work. */
export function wrapAsPassthrough(def: {
  type?: string;
  function?: { name: string; description?: string; parameters?: any };
  name?: string;
  description?: string;
  input_schema?: any;
}): StructuredTool {
  const name = def.function?.name ?? def.name;
  if (!name) throw new Error("wrapAsPassthrough: tool name is required");
  const description = def.function?.description ?? def.description ?? "";
  // Pass the JSON schema straight through. LangChain's tool() factory
  // accepts either a zod type or a plain object (JSON schema) and handles
  // the conversion — no need for hand-rolled type-by-type mapping here.
  const schema = def.function?.parameters ?? def.input_schema ?? z.any();
  return lcTool(
    async () => `${name} (executed client-side via SSE)`,
    { name, description, schema },
  );
}

/** Append the Provider's LangChain tools to the shared `tools` array.
 *  Built-in core tools (memory_md_*, bash, read, etc.) live directly in
 *  this file — Provider tools come through here as ready-to-bind
 *  StructuredTool instances. Idempotent — re-calling with the same
 *  Provider is a no-op. */
export function registerProviderTools(provider: import("@/services/providers/memory-provider.js").MemoryProvider): void {
  const existing = new Set(tools.map((t) => t.name));
  for (const t of provider.getTools()) {
    if (existing.has(t.name)) continue;
    tools.push(t);
    existing.add(t.name);
  }
}

/** Append plugin-contributed tools. Tagged with `_source="plugin"` so
 *  `syncExternalTools`'s reconcile loop (which only splices `_source="mcp"`)
 *  leaves them alone — MCP server up/down events must NOT delete plugin
 *  tools. Builtins still win on name collisions. */
export function registerPluginTools(pluginTools: StructuredTool[]): void {
  const existing = new Set(tools.map((t) => t.name));
  let added = 0;
  for (const t of pluginTools) {
    if (existing.has(t.name)) continue;
    (t as any)._source = "plugin";
    tools.push(t);
    existing.add(t.name);
    added++;
  }
  if (added < pluginTools.length) {
    log.warn({ skipped: pluginTools.length - added }, "plugin tools skipped (name collision with builtin)");
  }
}

/** Reconcile the `tools` array's MCP subset against `mcpTools` — the live set
 *  of currently-connected MCP tools. MCP tools that dropped off (server
 *  removed) are spliced out; new ones are appended. Builtins are never
 *  touched. Called after every MCP add/remove so the change is live on the
 *  NEXT agent turn without recompiling the graph: callModel re-binds tools
 *  every turn from this array (nodes.ts llmInvoke). Idempotent. */
export function syncExternalTools(mcpTools: StructuredTool[]): void {
  for (const t of mcpTools) (t as any)._source = "mcp";
  const incoming = new Map(mcpTools.map((t) => [t.name, t]));
  // Drop MCP tools no longer connected (iterate backwards for a safe splice).
  for (let i = tools.length - 1; i >= 0; i--) {
    if ((tools[i] as any)._source === "mcp" && !incoming.has(tools[i].name)) {
      tools.splice(i, 1);
    }
  }
  // Append newly-connected tools not already present (builtins win on name).
  const existing = new Set(tools.map((t) => t.name));
  for (const t of mcpTools) {
    if (!existing.has(t.name)) {
      tools.push(t);
      existing.add(t.name);
    }
  }
}
