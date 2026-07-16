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
  /** Human-readable label for the tool in approval prompts (e.g. "Bash" instead of "bash"). */
  userFacingName?: string;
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

// ── Bash execution ──
// Async streaming, timeout-bound, output-capped, abort-aware. Background
// tasks live in a session-scoped registry and are polled / killed via the
// `bash_output` tool.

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
// returns immediately. `bash_output` queries `getBgTask(id, sessionId)` later.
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
    // surface live output without waiting for the LLM to poll bash_output.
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
        "Avoid interactive or long-running commands (browser automation, external URLs, GUI apps, " +
        "installs/builds, servers, watchers, daemons) unless you set `run_in_background`. " +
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
        "use `bash_output(id='<id>')` to poll, action='kill' to terminate. " +
        "Use this for any command that blocks until an external/GUI process resolves — browser automation, " +
        "external URLs, GUI apps, installs/builds, servers, watchers, daemons.",
    ),
});

export const bashTool = ToolMeta({ displayKeys: ["command"], timing: true, interactive: InteractiveType.ToolApproval, riskLevel: "high", userFacingName: "Bash" })(lcTool(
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
          `Output streams live via bg:task:output; use bash_output(id='${id}') to poll, action='kill' to terminate.`;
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
      "use `bash_output(id='<id>')` to poll, action='kill' to terminate. Use this for any command that blocks " +
      "until an external or GUI process resolves — browser automation, navigating an external URL, launching a " +
      "GUI app, installing/compiling packages, dev servers, watchers, daemons. The tool returns at once, so tell " +
      "the user the task has started and poll `bash_output` to report completion. Background output is capped at " +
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

// --- bash_output: poll / kill background bash tasks ---
const bashOutputSchema = z.object({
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
    name: "bash_output",
    description:
      "Poll or kill a background task started by `bash` with `run_in_background: true`. " +
      "Three actions: 'output' (default) returns current stdout/stderr and a status header; " +
      "'kill' terminates the task with SIGTERM (5s SIGKILL escalation); " +
      "'is_running' returns a plain 'true'/'false'. Tasks are retained for 1h after completion; " +
      "after that the id is GC'd and this tool returns 'No such background task'.",
    schema: bashOutputSchema,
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

export const readTool = ToolMeta({ displayKeys: ["path"], readOnly: true, userFacingName: "Read" })(lcTool(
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

export const writeTool = ToolMeta({ displayKeys: ["path"], showDiff: true, mutates: true, interactive: InteractiveType.ToolApproval, riskLevel: "medium", userFacingName: "Write" })(lcTool(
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

export const updateTool = ToolMeta({ displayKeys: ["path"], showDiff: true, mutates: true, interactive: InteractiveType.ToolApproval, riskLevel: "medium", userFacingName: "Update" })(lcTool(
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

// --- memory tool (curated MD notes — always on, like bash/web_search) ---
// Single entry point with two shapes: a lone action+content/old_text,
// or an `operations` batch applied atomically against the final char
// budget. Whole-entry semantics: old_text is a short unique substring
// identifying an entry; the WHOLE entry is replaced/removed. No read
// tool — content is already in the system prompt as a frozen snapshot.
// Writes notify the active external Provider (fireMemoryWrite) for
// L1 → L4 mirroring.
export const memoryTool = ToolMeta({ displayKeys: ["target", "action", "operations"], riskLevel: "low", mutates: true })(lcTool(
  async ({
    target = "memory",
    action,
    content,
    old_text,
    operations,
  }: {
    target?: "memory" | "user";
    action?: "add" | "replace" | "remove";
    content?: string;
    old_text?: string;
    operations?: Array<{ action: "add" | "replace" | "remove"; content?: string; old_text?: string }>;
  }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const mn = await import("@/services/memory-notes.js");
    const { fireMemoryWrite } = await import("@/services/providers/memory/hooks.js");
    let r: ReturnType<typeof mn.addEntry>;
    if (operations && operations.length) r = mn.applyBatch(target, operations);
    else if (action === "add") r = mn.addEntry(target, content ?? "");
    else if (action === "replace") r = mn.replaceEntry(target, old_text ?? "", content ?? "");
    else if (action === "remove") r = mn.removeEntry(target, old_text ?? "");
    else r = { ok: false, target, reason: "empty", charCount: 0, charLimit: 0, note: "provide action+content/old_text, or operations" };
    if (r.ok) {
      // Mirror non-remove writes to the active Provider (L1 → L4).
      const written = operations && operations.length
        ? operations.filter((o) => o.action !== "remove").map((o) => o.content ?? "")
        : action === "remove" ? [] : [content ?? ""];
      for (const w of written.filter(Boolean)) void fireMemoryWrite({ sessionId: sid }, target, w);
    }
    return JSON.stringify(r);
  },
  {
    name: "memory",
    description:
      "Save durable facts to persistent memory (MEMORY.md / USER.md) that survive across sessions. " +
      "Memory is injected into every future turn as a frozen snapshot, so keep entries compact and high-signal.\n\n" +
      "HOW: make ALL changes in ONE call via an 'operations' array (each item: {action, content?, old_text?}). " +
      "The batch applies atomically and the char limit is checked only on the FINAL result — so one call can " +
      "remove/replace stale entries to free room AND add new ones, even when an add alone would overflow. " +
      "Use the bare action/content/old_text fields only for a single lone change.\n\n" +
      "WHEN: save proactively when the user states a preference, correction, or personal detail, or you learn a " +
      "stable fact about their environment, conventions, or workflow. Priority: user preferences & corrections > " +
      "environment facts > procedures. The best memory stops the user repeating themselves.\n\n" +
      "IF FULL: an add is rejected with the current entries shown. Reissue as ONE batch that removes or shortens " +
      "enough stale entries and adds the new one together.\n\n" +
      "TARGETS: 'user' = who the user is (name, role, preferences, style). 'memory' = your notes (environment, " +
      "conventions, tool quirks, lessons).\n\n" +
      "replace/remove: old_text is a SHORT UNIQUE SUBSTRING identifying the WHOLE entry — the entire entry is " +
      "replaced or removed, not just the substring. Skip trivial/obvious info, raw data dumps, and task progress.",
    schema: z.object({
      target: z.enum(["memory", "user"]).describe("'memory' = your personal notes; 'user' = the user profile."),
      action: z.enum(["add", "replace", "remove"]).optional().describe("Single-op action. Omit when using 'operations'."),
      content: z.string().optional().describe("Entry content. Required for add/replace (single-op)."),
      old_text: z.string().optional().describe("Short unique substring identifying the whole entry to replace/remove (single-op)."),
      operations: z.array(z.object({
        action: z.enum(["add", "replace", "remove"]),
        content: z.string().optional().describe("Entry content for add/replace."),
        old_text: z.string().optional().describe("Substring identifying the entry for replace/remove."),
      })).optional().describe("Batch applied atomically in one call; char limit checked on the FINAL result. Preferred for multiple changes or consolidating to make room."),
    }),
  },
));


// --- cron tool ---

export const cronListTool = ToolMeta({ displayKeys: [], readOnly: true })(lcTool(
  async (_args: Record<string, never>, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const { listCronJobs } = await import("@/services/cron.js");
    // Session-scoped: only jobs this session created (cron_add stamps the
    // sessionId on create). One line per job — id first so cron_remove can
    // lift it directly.
    const jobs = (await listCronJobs()).filter((j) => j.sessionId === sid);
    if (!jobs.length) return "No cron jobs in this session.";
    return jobs.map((j) =>
      `[${j.id}] ${j.name} | ${j.cron}${j.runOnce ? " | one-shot" : ""} | ${j.enabled ? "enabled" : "disabled"} | ${new Date(j.createdAt).toISOString().slice(0, 19)} | ${j.task.slice(0, 100)}`,
    ).join("\n");
  },
  {
    name: "cron_list",
    description:
      "List the cron jobs created in the current session with id, name, schedule, enabled state, and prompt. " +
      "Use before cron_remove to discover job ids. One line per job.",
    schema: z.object({}),
  },
));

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

export const cronRemoveTool = ToolMeta({ displayKeys: ["id"], mutates: true })(lcTool(
  async ({ id }: { id: string }) => {
    const { removeCronJob, getCronJob } = await import("@/services/cron.js");
    const existing = getCronJob(id);
    if (!existing) return `Cron job ${id} not found.`;
    await removeCronJob(id);
    return `Cron job removed — id: ${id} | name: ${existing.name}`;
  },
  {
    name: "cron_remove",
    description:
      "Permanently delete a cron job by id: stops the schedule, deletes its job file + run history, and removes its scratch session. " +
      "Find the id with cron_list first. Irreversible.",
    schema: z.object({
      id: z.string().describe("The cron job id (from cron_list)."),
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

export const taskListTool = ToolMeta({ displayKeys: [], readOnly: true })(lcTool(
  async (_args: Record<string, never>, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const { listAllTasks } = await import("@/services/task.js");
    // Session-scoped: only tasks this session created. id first so task_remove
    // can lift it directly; status is the lifecycle verb.
    const tasks = (await listAllTasks()).filter((t) => t.sessionId === sid);
    if (!tasks.length) return "No tasks in this session.";
    return tasks.map((t) =>
      `[${t.id}] ${t.name} | ${t.status} | ${new Date(t.createdAt).toISOString().slice(0, 19)} | ${t.description.slice(0, 100)}`,
    ).join("\n");
  },
  {
    name: "task_list",
    description:
      "List the tasks created in the current session with id, name, lifecycle status (pending/running/paused/completed/failed/cancelled), and description. " +
      "Use before task_remove to find ids. One line per task.",
    schema: z.object({}),
  },
));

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

export const taskRemoveTool = ToolMeta({ displayKeys: ["id"], mutates: true })(lcTool(
  async ({ id }: { id: string }) => {
    const { cancelTask } = await import("@/services/task.js");
    // The task store is a state machine with no hard delete; "remove" cancels
    // (transitions to terminal 'cancelled'). Only non-terminal tasks can move.
    const t = await cancelTask(id);
    if (!t) return `Task ${id} not found or already in a terminal state.`;
    return `Task cancelled — id: ${t.id} | name: ${t.name} | status: ${t.status}`;
  },
  {
    name: "task_remove",
    description:
      "Remove a task from the active set. The task store has no hard delete, so this cancels it — transitioning to terminal status 'cancelled'. " +
      "Tasks already completed/failed/cancelled are unaffected. Find the id with task_list first.",
    schema: z.object({
      id: z.string().describe("The task id (from task_list)."),
    }),
  },
));

/** Truncate to `max` UTF-16 code units without splitting a surrogate pair.
 *  A naive `slice(0, max)` can leave a lone high surrogate (emoji, astral
 *  CJK) that renders as U+FFFD and breaks JSON round-trips through the
 *  checkpoint. `codePointAt(max-1) > 0xFFFF` is true iff that index holds a
 *  high surrogate, in which case its low surrogate sits at `max`. Shared by
 *  both subagent paths. */
export function truncateSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.codePointAt(max - 1)! > 0xFFFF ? s.slice(0, max - 1) : s.slice(0, max);
}

// --- subagent tool: the single Claude Code delegation primitive ----------
// Two modes share one tool so the LLM is never offered overlapping dispatch
// options:
//  - Peer dispatch (`name` = one or more REGISTERED agents): each target runs
//    in its OWN session and returns an `[@name …]` block. This is how the
//    multi-agent panel's named peers are reached — the home agent reads the
//    `<team>` roster and fans work out to specialists.
//  - Nested Task (no `name`): spawn a fresh sub-agent in the PARENT session
//    (shared history), auto-named, multi-turn with mid-run command injection
//    and `previousAnswer` needs-input resumption. Claude Code "Task" semantics.
// Cycle detection (registry parentName chain) guards both. Distinct from
// `task_add` (async state-machine task). `subagent` is sync + in-foreground.
export const subagentTool = ToolMeta({ displayKeys: ["name", "description"] })(lcTool(
  async (
    {
      description,
      name,
      prompt,
      previousAnswer,
    }: {
      description?: string;
      name?: string | string[];
      prompt?: string | string[];
      previousAnswer?: string;
    },
    config?: any,
  ) => {
    const { registerAgent, getAgent, setAgentStatus, wouldCreateCycle, consumeCommand } = await import("./registry.js");
    const { invoke } = await import("./index.js");
    const parentSessionId = (config?.configurable?.sessionId as string | undefined) ?? DEFAULT_SESSION;
    const parentName = (config?.configurable?.agentName as string | undefined) ?? "main";
    const signal = config?.signal as AbortSignal | undefined;
    const mode = config?.configurable?.mode;

    // ── Peer dispatch: `name` targets registered agents, each in its own session.
    const names = (Array.isArray(name) ? name : name ? [name] : [])
      .map((n) => String(n).trim()).filter(Boolean);
    if (names.length) {
      const broadcast = !Array.isArray(prompt);
      const prompts = broadcast
        ? names.map(() => String(prompt ?? ""))
        : (prompt as string[]).map((p) => String(p));
      if (prompts.length !== names.length) {
        return `[subagent] \`prompt\` array length (${prompts.length}) must match \`name\` (${names.length}), or pass a single \`prompt\` string to broadcast to all.`;
      }
      if (prompts.some((p) => !p.trim())) {
        return `[subagent] every \`prompt\` must be non-empty.`;
      }
      // Parallel run — each peer lives in its OWN session, so they share no
      // inflight gate (the only gate is the process-wide `withSlot` cap of
      // 64 in api/concurrency.ts, far above any realistic fan-out). The
      // earlier "per-thread deadlock" claim was wrong: that gate doesn't
      // exist, and serialising peers was an N× latency penalty on every
      // dispatch. Aborts propagate via the shared `signal`; in-flight peers
      // are stopped, queued peers are skipped, and the result list keeps
      // original name order so the home agent can map blocks → targets.
      //
      // `forwardChunk` re-tags every peer chunk with the peer's name and
      // hands it to the home's `onChunk` (plumbed in by the SSE chat route
      // for the top-level user-facing call). The renderer's chat store
      // routes each chunk by `agent` into a per-peer bubble inside the
      // delegate card, so the home user sees peers stream live instead of
      // dropping in a single block at the end of the dispatch.
      const { getPluginAgent } = await import("@/services/plugins/agents.js");
      const blocks: string[] = new Array(names.length);
      // The home SSE consumer installs `onChunk` via configurable when it
      // dispatches the top-level call (see graphConfig in agents/index.ts).
      // The subagent tool reads it back here to forward peer chunks
      // tagged with the peer's name back to the home renderer.
      const onChunk: ((c: any) => void) | undefined = config?.configurable?.onChunk;
      await Promise.all(names.map(async (n, i) => {
        // Re-tag every peer's chunk with the peer's display name and
        // hand it to the home's `onChunk`. Declared inside the map so it
        // closes over the per-iteration `n` (TS doesn't hoist the param).
        const forwardChunk = (chunk: any) => {
          if (!onChunk) return;
          if (typeof chunk === "string") onChunk({ type: "token", content: chunk, agent: n });
          else if (chunk && typeof chunk === "object" && "type" in chunk) onChunk({ ...chunk, agent: n });
        };
        if (signal?.aborted) { blocks[i] = `[@${n} stopped]`; return; }
        const target = getAgent(n);
        // No live peer but a plugin-agent template → seeded nested invoke: the
        // template's systemPrompt front-loads the specialist's role, then a
        // single unattended invoke runs the graph's own callModel⇄tools loop to
        // completion (multi-tool work, no outer turn loop needed).
        const pluginAgent = !target ? getPluginAgent(n) : undefined;
        if (!target && !pluginAgent) { blocks[i] = `[@${n} error] no agent registered under "@${n}".`; return; }
        if (pluginAgent) {
          if (signal?.aborted) { blocks[i] = `[@${n} stopped]`; return; }
          const tempName = `plug-${crypto.randomUUID().slice(0, 6)}`;
          registerAgent({ name: tempName, sessionId: parentSessionId, parentName, persona: (config?.configurable?.persona as string | undefined) ?? "lucky", model: pluginAgent.model ?? "", description: pluginAgent.description.slice(0, 200), status: "running" });
          try {
            const gen = await invoke(`${pluginAgent.systemPrompt}\n\n# Task\n${prompts[i]}`, { sessionId: parentSessionId, streaming: true, agentName: tempName, mode, unattended: true, reentrant: true, signal, onChunk: forwardChunk }) as AsyncGenerator<any>;
            const acc: string[] = [];
            let paused = false;
            for await (const chunk of gen) {
              if (signal?.aborted) break;
              forwardChunk(chunk);
              if (typeof chunk === "string") acc.push(chunk);
              else if (chunk?.type === "token") acc.push(chunk.content ?? "");
              else if (chunk?.type === "interrupt") { paused = true; break; }
            }
            if (paused) { setAgentStatus(tempName, "idle"); blocks[i] = `[@${n} needs input]\n\nPaused mid-turn for a question or approval a dispatch can't answer.`; return; }
            const text = truncateSafe(acc.join(""), 4000) || "(no output)";
            if (signal?.aborted) { setAgentStatus(tempName, "idle"); blocks[i] = `[@${n} stopped]\n${text}`; }
            else { setAgentStatus(tempName, "done"); blocks[i] = `[@${n} replied]\n${text}`; }
          } catch (e: any) {
            if (signal?.aborted || e?.name === "AbortError") { setAgentStatus(tempName, "idle"); blocks[i] = `[@${n} stopped]`; }
            else { setAgentStatus(tempName, "failed"); blocks[i] = `[@${n} error] ${e?.message ?? String(e)}`; }
          }
          return;
        }
        if (wouldCreateCycle(parentName, n)) { blocks[i] = `[@${n} skipped] would create a cycle ("@${n}" is an ancestor of "@${parentName}").`; return; }
        if (signal?.aborted) { blocks[i] = `[@${n} stopped]`; return; }
        // Narrows `target` from `AgentRecord | undefined` to `AgentRecord` — the
        // earlier `if (!target && !pluginAgent) return;` excluded undefined,
        // and we just took the `pluginAgent` branch above which leaves `target`
        // truthy. The explicit cast is for TS's flow analysis to see it.
        if (!target) { blocks[i] = `[@${n} error] target lost mid-dispatch`; return; }
        setAgentStatus(n, "running");
        try {
          const gen = await invoke(prompts[i], {
            sessionId: target.sessionId,
            streaming: true,
            agentName: n,
            mode,
            // A dispatched peer has no human at a window to answer approvals;
            // run it unattended so its tools auto-execute and never pause.
            unattended: true,
            signal,
            onChunk: forwardChunk,
          }) as AsyncGenerator<any>;
          const acc: string[] = [];
          let paused = false;
          for await (const chunk of gen) {
            if (signal?.aborted) break;
            forwardChunk(chunk);
            if (typeof chunk === "string") acc.push(chunk);
            else if (chunk?.type === "token") acc.push(chunk.content ?? "");
            // Unattended skips approvals, but an `ask` or resume-time guard
            // can still pause the graph — capture it instead of dropping the
            // chunk and mislabelling the peer "done" with "(no output)".
            else if (chunk?.type === "interrupt") { paused = true; break; }
          }
          if (paused) {
            setAgentStatus(n, "idle");
            blocks[i] = `[@${n} needs input]\n\nPaused mid-turn for a question or approval a dispatch can't answer. Open "@${n}" in its own window to resume.`;
            return;
          }
          const text = truncateSafe(acc.join(""), 4000) || "(no output)";
          const needsInput = text.match(/\[needs input:\s*([^\]]+)\]/);
          if (needsInput) {
            setAgentStatus(n, "idle");
            blocks[i] = `[@${n} needs input]\n\n${needsInput[1].trim()}\n\nCall \`subagent(name="${n}", prompt="<answer>")\` to continue.`;
          } else if (signal?.aborted) {
            // Stop arrived mid-stream — keep the partial, don't mark `failed`.
            setAgentStatus(n, "idle");
            blocks[i] = `[@${n} stopped]\n${text}`;
          } else {
            setAgentStatus(n, "done");
            blocks[i] = `[@${n} replied]\n${text}`;
          }
        } catch (e: any) {
          if (signal?.aborted || e?.name === "AbortError") {
            setAgentStatus(n, "idle");
            blocks[i] = `[@${n} stopped]`;
          } else {
            setAgentStatus(n, "failed");
            blocks[i] = `[@${n} error] ${e?.message ?? String(e)}`;
          }
        }
      }));
      return blocks.join("\n\n---\n\n");
    }

    // ── Nested Task: spawn a fresh sub-agent in the parent's session.
    if (!description?.trim()) {
      return `[subagent] either \`name\` (a registered peer to dispatch to) or \`description\` (a task for a fresh sub-agent) is required.`;
    }
    const agentName = `sub-${crypto.randomUUID().slice(0, 6)}`;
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
      // Loop: each iteration is one LLM turn. Between turns the sub-agent
      // checks the registry for a `pendingCommand` injected by the TUI's
      // `/command` or the API's POST /agents/:name/messages — the "parent
      // can redirect a running sub-agent mid-run" pattern, cheap, no
      // LangGraph interrupt plumbing. Exits on `[needs input:]` with no
      // queued command, abort, or 20 turns (YAGNI cap).
      let turnPrompt = fullPrompt;
      let turn = 0;
      const MAX_TURNS = 20;
      let lastText = "";
      while (turn < MAX_TURNS) {
        turn++;
        const gen = await invoke(turnPrompt, {
          sessionId: parentSessionId,
          streaming: true,
          agentName,
          mode,
          // The sub-agent shares the caller's session, so this is a
          // re-entrant invoke (must not abort the caller's inflight entry)
          // and it runs unattended (no window to answer its own approvals).
          unattended: true,
          reentrant: true,
          signal,
        }) as AsyncGenerator<any>;
        const acc: string[] = [];
        let paused = false;
        for await (const chunk of gen) {
          if (signal?.aborted) break;
          if (typeof chunk === "string") acc.push(chunk);
          else if (chunk?.type === "token") acc.push(chunk.content ?? "");
          else if (chunk?.type === "interrupt") { paused = true; break; }
        }
        // Stop on parent abort before consumeCommand would kick off another
        // invoke on the now-aborted signal (which throws and masks the
        // partial text already captured this turn).
        if (signal?.aborted) {
          setAgentStatus(agentName, "idle");
          return `[subagent "${agentName}" stopped]`;
        }
        if (paused) {
          setAgentStatus(agentName, "idle");
          return `[subagent "${agentName}" paused]\n\nIt hit a question or approval a dispatch can't answer. Re-invoke with the answer as \`previousAnswer\` to continue, or run it in its own window.`;
        }
        lastText = truncateSafe(acc.join(""), 4000) || "(no text output)";

        const queued = consumeCommand(agentName);
        if (queued) {
          // Mid-run command: re-invoke with the queued instruction appended.
          turnPrompt = `${lastText}\n\n[New command from parent/user: ${queued}]`;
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
      "The single delegation primitive (Claude Code model). Two modes: " +
      "(1) PEER DISPATCH — pass `name` (one registered agent, or an array to fan out) plus `prompt` (a single string broadcast to all, or a parallel array paired positionally with `name`); each target runs in its OWN session and returns an `[@name replied|error|stopped|skipped|needs input]` block. Pick specialists from the `<team>` roster in your system prompt. " +
      "(2) NESTED TASK — omit `name` and pass `description`; a fresh sub-agent spawns in YOUR session (shared history), runs up to 20 turns, and streams live. Use it to decompose a hard problem or run side work. " +
      "Cycle detection blocks dispatching to yourself or any ancestor. If a target/sub-agent needs clarification it emits `[needs input: …]`; re-invoke with `previousAnswer` (nested) or `prompt` (peer) to continue.",
    schema: z.object({
      name: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe("Peer-dispatch mode: one registered agent name or an array of them (without the leading `@`). Omit for a fresh nested task."),
      prompt: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe("Peer-dispatch: one prompt broadcast to every `name`, or a parallel array paired positionally with `name`."),
      description: z
        .string()
        .optional()
        .describe("Nested-task mode: the task for a fresh sub-agent (it shares your conversation history, so include only what's specific to the sub-task)."),
      previousAnswer: z
        .string()
        .optional()
        .describe("Nested-task follow-up: the answer to a `[needs input: …]` the sub-agent asked last turn."),
    }),
  },
));

// --- plan mode tools (Claude Code parity) -----------------------------
// enter_plan_mode and exit_plan_mode are callable by the LLM so it can
// drive its own plan → execute cycle instead of waiting for the user
// to shift+tab. enter_plan_mode just flips the agent mode; exit_plan_mode
// persists the plan to disk + prompts the user to approve before
// switching back to execution mode.

export const enterPlanModeTool = ToolMeta({ displayKeys: [], riskLevel: "low" })(lcTool(
  async (_args: Record<string, never>, config?: any) => {
    setMode("plan");
    return [
      "Switched to PLAN mode.",
      "Tools are now read-only (read/find/web_search/skill/ask).",
      "Use your next turn to produce a concrete step-by-step plan as your text response.",
      "When the plan is ready, call exit_plan_mode with the plan text to persist it to disk and request user approval.",
    ].join("\n");
  },
  {
    name: "enter_plan_mode",
    description:
      "Enter plan mode (Claude Code parity). Tool set is restricted to read-only operations; " +
      "use your next turn to produce a concrete step-by-step plan as text. Call exit_plan_mode " +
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
        toolName: "exit_plan_mode",
        args: { plan, planFile },
        riskLevel: "medium",
        reason: `Plan written to ${planFile}. Approve to switch to execution mode and start implementing.`,
      }],
    }) as { behavior?: "allow" | "deny"; feedback?: string } | undefined;

    if (choice?.behavior === "deny") {
      return `Plan saved at ${planFile} but NOT approved${choice.feedback ? ` — feedback: ${choice.feedback}` : ""}. Stay in plan mode to revise.`;
    }
    setMode("default");
    return `Plan approved and persisted at ${planFile}. Switched to execution mode — proceed with implementation.`;
  },
  {
    name: "exit_plan_mode",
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

/** Resolve a `date` ("today" / "yesterday" / "2026-07-10") to a ms-epoch
 *  [start, start+24h) range for that calendar day. Day bounds are local so
 *  the user's 'yesterday' tracks their timezone, not UTC; created_at is
 *  stored as Date.now() (UTC ms) so the comparison holds. */
function resolveTimeRange(date: string | undefined): { sinceMs?: number; untilMs?: number } {
  if (!date) return {};
  const dayMs = 86_400_000;
  const localMidnight = (y: number, m0: number, d: number): number => new Date(y, m0, d).getTime();
  const startOfToday = (): number => { const n = new Date(); return localMidnight(n.getFullYear(), n.getMonth(), n.getDate()); };
  const s = date.trim().toLowerCase();
  let start: number | undefined;
  if (s === "today") start = startOfToday();
  else if (s === "yesterday") start = startOfToday() - dayMs;
  else {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
    if (m) start = localMidnight(+m[1], +m[2] - 1, +m[3]);
  }
  return start !== undefined ? { sinceMs: start, untilMs: start + dayMs } : {};
}

/** LLM-facing role names (Hermes `session_search` parity: user/assistant/tool)
 *  mapped to the literal `role` values stored in messages_fts — LangChain
 *  message `.type` lowercased. SystemMessage never reaches the FTS index, so
 *  it has no mapping. The default omits tool output (large, rarely what the
 *  caller wants); pass role_filter="tool" to opt in. */
const ROLE_ALIASES: Record<string, string> = {
  user: "human", human: "human",
  assistant: "ai", ai: "ai",
  tool: "tool",
};
function resolveRoles(filter?: string): string[] {
  if (!filter || !filter.trim()) return ["human", "ai"];
  const mapped = filter
    .split(",")
    .map((s) => ROLE_ALIASES[s.trim().toLowerCase()] ?? null)
    .filter((r): r is string => r !== null);
  return mapped.length ? Array.from(new Set(mapped)) : ["human", "ai"];
}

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
export const sessionSearchTool = ToolMeta({ displayKeys: ["query"], readOnly: true })(lcTool(
  async ({ query, role_filter, date, limit }: { query?: string; role_filter?: string; date?: string; limit?: number }, config?: any) => {
    try {
      const { searchFts } = await import("@/agents/checkpoint.js");
      const sid = config?.configurable?.sessionId;
      // Always scope to the active session — the caller already knows which
      // conversation it's in; exposing a session picker just invites the LLM
      // to guess wrong ids.
      const threadIds = sid ? [sid] : undefined;
      const { sinceMs, untilMs } = resolveTimeRange(date);
      const hits = searchFts({
        query,
        threadIds,
        roles: resolveRoles(role_filter),
        since: sinceMs,
        until: untilMs,
        limit: limit ?? 10,
      });
      if (hits.length === 0) {
        const when = (sinceMs || untilMs) ? " on that day" : "";
        return query ? `No matches for "${query}"${when}.` : `No messages found${when}.`;
      }
      // Format: one line per hit, newest first. Snippets bounded at 120
      // chars to keep the LLM's parse cost predictable on long archives.
      // A compaction-summary hit is flagged so the caller knows it's a
      // condensed recap, not verbatim — the original turns it summarised
      // are still individually searchable (the archive is never pruned).
      return hits.map((h, i) => {
        const ts = new Date(h.created_at).toISOString().slice(0, 19).replace("T", " ");
        // Prefix emitted by the context-compaction summarizer; hardcoded here
        // (not imported) to avoid the checkpoint/tools cycle. Best-effort —
        // FTS5 snippets window around the match, so a late-windowed summary
        // hit may not carry the prefix.
        const isSummary = h.snippet.startsWith("[CONTEXT COMPACTION");
        const cap = isSummary ? 280 : 120;
        const snip = h.snippet.length > cap ? h.snippet.slice(0, cap) + "..." : h.snippet;
        const tag = isSummary ? " ⟨compaction summary⟩" : "";
        return `[${i + 1}] ${ts} ${h.role}${tag} (${h.thread_id}): ${snip}`;
      }).join("\n");
    } catch (e) {
      return `session_search error: ${(e as Error).message}`;
    }
  },
  {
    name: "session_search",
    description:
      "Full-text search the active session's archived conversation history, optionally bounded " +
      "to a calendar day. Use this when the user references a past turn by topic, phrase, partial " +
      "quote, OR by when it happened ('yesterday', 'what did I do on July 10'). Returns up to N hits " +
      "with timestamp + role + snippet. For a time-based lookup with no specific phrase, leave " +
      "`query` empty and pass `date` — the tool returns the newest messages from that day. " +
      "Unlike memory_search (which hits the semantic mem0 store for curated facts), session_search " +
      "is a verbatim transcript lookup — fast, exact, and cold.",
    schema: z.object({
      query: z.string().optional().describe("Full-text search query. Tokens are prefix-matched (so 'lucky' matches 'luckyChar'). Omit for a pure day-based lookup (pass date)."),
      date: z.string().optional().describe("A calendar day to search: 'today', 'yesterday', or an ISO date like '2026-07-10'. Expands to that full local day. Use this for 'what did I do on <day>'."),
      role_filter: z.string().optional().describe(
        "Optional comma-separated roles to include. Defaults to 'user,assistant' (tool output is usually noise). " +
        "Pass 'user,assistant,tool' to include tool output, or 'tool' to search tool output only. " +
        "user=human, assistant=ai.",
      ),
      limit: z.number().int().positive().max(50).optional().describe("Max hits to return (default 10)."),
    }),
  },
));

export const tools: StructuredTool[] = [bashTool, bashOutputTool, readTool, writeTool, updateTool, findTool, memoryTool, sessionSearchTool, cronListTool, cronAddTool, cronRemoveTool, taskListTool, taskAddTool, taskRemoveTool, subagentTool, skillTool, askTool, webSearchTool, editPersonaTool, enterPlanModeTool, exitPlanModeTool];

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
 *  Built-in core tools (memory, bash, read, etc.) live directly in
 *  this file — Provider tools come through here as ready-to-bind
 *  StructuredTool instances. Idempotent — re-calling with the same
 *  Provider is a no-op.
 *
 *  Hermes-aligned model: providers expose tool schemas via
 *  `provider.getToolSchemas()` and dispatch calls through
 *  `provider.handleToolCall(name, args, kwargs)`. Each schema becomes a
 *  LangChain tool whose body forwards into the provider's dispatcher —
 *  the LLM only ever sees one StructuredTool per provider tool, but the
 *  execution path is uniform with hermes. */
export function registerProviderTools(provider: import("@/services/providers/memory/provider.js").MemoryProvider): void {
  const existing = new Set(tools.map((t) => t.name));
  for (const schema of provider.getToolSchemas()) {
    if (existing.has(schema.name)) continue;
    const wrapped = lcTool(
      async (args: Record<string, unknown>, config?: { configurable?: { sessionId?: string } }) => {
        const sid = config?.configurable?.sessionId ?? DEFAULT_SESSION;
        const result = await provider.handleToolCall!(schema.name, args, { sessionId: sid });
        return typeof result === "string" ? result : JSON.stringify(result);
      },
      {
        name: schema.name,
        description: schema.description,
        schema: schemaToZod(schema.parameters),
      },
    );
    (wrapped as any)._source = "provider";
    tools.push(wrapped);
    existing.add(schema.name);
  }
}

/** Translate an OpenAI-style JSON schema (provider's `parameters`) into
 *  the Zod shape LangChain's tool factory needs. Mirrors the OpenAI
 *  function-calling shape we receive from `provider.getToolSchemas()`;
 *  primitive types covered, deep object/array validation skipped
 *  (LangChain's tool() serialises whatever zod returns back into a JSON
 *  schema that the LLM reads anyway — runtime coercion isn't lost, only
 *  the intellisense). */
function schemaToZod(params: { type: "object"; properties: Record<string, any>; required?: string[] }) {
  const shape: Record<string, any> = {};
  for (const [key, raw] of Object.entries(params.properties ?? {})) {
    const t = raw?.type;
    if (t === "string") shape[key] = z.string().optional();
    else if (t === "integer" || t === "number") shape[key] = z.number().optional();
    else if (t === "boolean") shape[key] = z.boolean().optional();
    else if (t === "array") shape[key] = z.array(z.any()).optional();
    else shape[key] = z.any();
  }
  return z.object(shape);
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
