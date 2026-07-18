import { tool as lcTool } from "langchain";
import type { StructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { interrupt } from "@langchain/langgraph";
import { spawn, type ChildProcess } from "child_process";
import { mkdir as mkdirAsync, writeFile as writeFileAsync } from "fs/promises";
import { join, resolve } from "path";
import fs from "fs";
import fg from "fast-glob";
import iconv from "iconv-lite";
import { writeFile, readFile, getFileSize } from "@/services/filesystem.js";
import { extractToolMeta } from "./runtime/tool-meta.js";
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
  /** Whether the approval dialog may offer "don't ask again" (persist-allow).
   *  Defaults to true when unset; a tool sets false to suppress that option —
   *  CC's `shouldShowAlwaysAllowOptions()` gate. */
  alwaysAllow?: boolean;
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

/** CC BashTool/prompt.ts getSimplePrompt verbatim (the external user-facing variant;
 *  the ant-native / undercover / sandbox variant is intentionally not ported — lucky
 *  has no `bun:bundle` runtime and no per-uid sandboxing). The description steers
 *  the model AWAY from find/grep/cat/head/tail/sed/awk/echo and TOWARD Glob/Grep/Read/Edit/Write. */
const BASH_DESCRIPTION =
  "Executes a given bash command and returns its output.\n\n" +
  "The working directory persists between commands, but shell state does not. The shell environment is initialized from the user's profile (bash or zsh).\n\n" +
  "IMPORTANT: Avoid using this tool to run `find`, `grep`, `cat`, `head`, `tail`, `sed`, `awk`, or `echo` commands, unless explicitly instructed or after you have verified that a dedicated tool cannot accomplish your task. Instead, use the appropriate dedicated tool as this will provide a much better experience for the user:\n" +
  "- File search: Use Glob (NOT find or ls)\n" +
  "- Content search: Use Grep (NOT grep or rg)\n" +
  "- Read files: Use Read (NOT cat/head/tail)\n" +
  "- Edit files: Use Edit (NOT sed/awk)\n" +
  "- Write files: Use Write (NOT echo >/cat <<EOF)\n" +
  "- Communication: Output text directly (NOT echo/printf)\n\n" +
  "While the Bash tool can do similar things, it's better to use the built-in tools as they provide a better user experience and make it easier to review tool calls and give permission.\n\n" +
  "# Instructions\n" +
  "- If your command will create new directories or files, first use this tool to run `ls` to verify the parent directory exists and is the correct location.\n" +
  "- Always quote file paths that contain spaces with double quotes in your command (e.g., cd \"path with spaces/file.txt\")\n" +
  "- Try to maintain your current working directory throughout the session by using absolute paths and avoiding usage of `cd`. You may use `cd` if the User explicitly requests it.\n" +
  `You may specify an optional timeout in milliseconds (up to ${BASH_TIMEOUT_MAX}ms / ${BASH_TIMEOUT_MAX / 60000} minutes). By default, your command will timeout after ${BASH_TIMEOUT_DEFAULT}ms (${BASH_TIMEOUT_DEFAULT / 60000} minutes).\n` +
  "You can use the `run_in_background` parameter to run the command in the background. Only use this if you don't need the result immediately and are OK being notified when the command completes later. You do not need to check the output right away - you'll be notified when it finishes. You do not need to use '&' at the end of the command when using this parameter.\n" +
  "- When issuing multiple commands:\n" +
  "  - If the commands are independent and can run in parallel, make multiple Bash tool calls in a single message. Example: if you need to run \"git status\" and \"git diff\", send a single message with two Bash tool calls in parallel.\n" +
  "  - If the commands depend on each other and must run sequentially, use a single Bash call with '&&' to chain them together.\n" +
  "  - Use ';' only when you need to run commands sequentially but don't care if earlier commands fail.\n" +
  "  - DO NOT use newlines to separate commands (newlines are ok in quoted strings).\n" +
  "- For git commands:\n" +
  "  - Prefer to create a new commit rather than amending an existing commit.\n" +
  "  - Before running destructive operations (e.g., git reset --hard, git push --force, git checkout --), consider whether there is a safer alternative that achieves the same goal. Only use destructive operations when they are truly the best approach.\n" +
  "  - Never skip hooks (--no-verify) or bypass signing (--no-gpg-sign, -c commit.gpgsign=false) unless the user has explicitly asked for it. If a hook fails, investigate and fix the underlying issue.\n" +
  "- Avoid unnecessary `sleep` commands:\n" +
  "  - Do not sleep between commands that can run immediately — just run them.\n" +
  "  - If your command is long running and you would like to be notified when it finishes — use `run_in_background`. No sleep needed.\n" +
  "  - Do not retry failing commands in a sleep loop — diagnose the root cause.\n" +
  "  - If waiting for a background task you started with `run_in_background`, you will be notified when it completes — do not poll.\n";

const bashSchema = z.object({
  command: z
    .string()
    .describe("The shell command to execute. Can include pipes / redirects / chaining operators (e.g. `cd dir && build && test`). Must be self-contained. `~` expands to the user's home directory on every platform. Avoid interactive or long-running commands (browser automation, external URLs, GUI apps, installs/builds, servers, watchers, daemons) unless you set `run_in_background`. For scheduling use cron_add, not bash with sleep."),
  timeout: z
    .number()
    .int()
    .min(1000)
    .max(BASH_TIMEOUT_MAX)
    .optional()
    .describe(`Maximum execution time in milliseconds before SIGTERM. Defaults to ${BASH_TIMEOUT_DEFAULT / 1000}s, max ${BASH_TIMEOUT_MAX / 1000}s. Ignored when \`run_in_background: true\`.`),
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
    .describe("If true, spawn the command detached and return a task id immediately. Output streams live via the `bg:task:output` event (consumed by the WS bridge → frontend); use `bash_output(id='<id>')` to poll, action='kill' to terminate. Use this for any command that blocks until an external/GUI process resolves — browser automation, external URLs, GUI apps, installs/builds, servers, watchers, daemons."),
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
    description: BASH_DESCRIPTION,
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

// --- Read tool (CC FileReadTool/prompt.ts renderPromptTemplate verbatim) ---
// Renamed schema to align with CC: file_path (was path). line mode keeps
// startLine/lines (lucky's existing line-range API) — CC's offset/limit is
// byte-offset-based, not what lucky's filesystem layer returns. The cat -n
// line-numbered rendering is preserved verbatim.
const FILE_READ_MAX_LINES = 2000;

const readSchema = z.object({
  file_path: z.string().describe("The absolute path to the file to read."),
  startLine: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Line-range mode: zero-based line index to start reading from. Must be paired with `lines`."),
  lines: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Line-range mode: maximum number of lines to read. Must be paired with `startLine`."),
  size: z
    .boolean()
    .optional()
    .describe("If true, return only the file size in bytes without reading any content."),
});

const READ_DESCRIPTION =
  "Reads a file from the local filesystem. You can access any file directly by using this tool.\n" +
  "Assume this tool is able to read all files on the machine. If the User provides a path to a file assume that path is valid. It is okay to read a file that does not exist; an error will be returned.\n\n" +
  "Usage:\n" +
  "- The file_path parameter must be an absolute path, not a relative path\n" +
  `- By default, it reads up to ${FILE_READ_MAX_LINES} lines starting from the beginning of the file\n` +
  "- You can optionally specify a line offset and limit (especially handy for long files), but it's recommended to read the whole file by not providing these parameters\n" +
  "- When you already know which part of the file you need, only read that part. This can be important for larger files.\n" +
  "- Results are returned using cat -n format, with line numbers starting at 1\n" +
  "- Binary files are rejected with a size message — use a specialised skill (pdf, xlsx) for binary content. Non-UTF-8 text falls back to GBK on Windows.\n" +
  "- This tool can only read files, not directories. To read a directory, use the Bash tool with `ls`.\n" +
  "- Pagination via `more: startLine=N` still works; use `size: true` first if the file's size is unknown.";

export const readTool = ToolMeta({ displayKeys: ["file_path"], readOnly: true, userFacingName: "Read" })(lcTool(
  async (args: z.infer<typeof readSchema>, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const path = args.file_path;
    if (args.size) return `${getFileSize(path)} bytes`;

    // line mode — deliberately NOT recorded for fast-resume; a slice isn't
    // a complete file and re-attaching a snippet would mislead the model
    // after compaction. Full reads below are the only entry point.
    if (args.startLine !== undefined) {
      const r = await readFile(path, sid, { startLine: args.startLine, lines: args.lines }) as ReadLinesResult;
      if (r.totalLines === 0) return `--- ${path} is empty ---`;
      const start = args.startLine ?? 0;
      const end = start + r.lines.length;
      // cat -n format: line numbers starting from 1 (per-file, not zero-based startLine).
      // Pipes are kept because lucky's read model is line-based not offset-byte.
      const numbered = r.lines.map((l, i) => `${String(start + i + 1).padStart(7)}| ${l}`).join("\n");
      return `--- ${path} lines ${start}..${end - 1} of ${r.totalLines} ---\n` +
                `${numbered || "(empty)"}\n` +
                `--- ${r.lines.length} returned${r.hasMore ? ` | more: startLine=${end}` : " | end"}`;
    }
    // full read
    try {
      const full = await readFile(path, sid) as string;
      // Track for fast-resume (CC `extractReadFilesFromMessages` parity).
      void import("@/services/read-state.js").then(({ recordAccess }) => recordAccess(sid, path));
      return full;
    } catch { return "Not found: " + path; }
  },
  {
    name: "read",
    description: READ_DESCRIPTION,
    schema: readSchema,
  },
));

// --- Write tool (CC FileWriteTool/prompt.ts getWriteToolDescription verbatim) ---
// Renamed `path` → `file_path` for CC alignment. Same whole-file overwrite
// semantics; lines/content size is uncapped to match CC's contract.
const WRITE_DESCRIPTION =
  "Writes a file to the local filesystem.\n\n" +
  "Usage:\n" +
  "- This tool will overwrite the existing file if there is one at the provided path.\n" +
  "- If this is an existing file, you MUST use the Read tool first to read the file's contents. This tool will fail if you did not read the file first.\n" +
  "- Prefer the Edit tool for modifying existing files — it only sends the diff. Only use this tool to create new files or for complete rewrites.\n" +
  "- NEVER create documentation files (*.md) or README files unless explicitly requested by the User.\n" +
  "- Only use emojis if the user explicitly requests it. Avoid writing emojis to files unless asked.\n" +
  "- Each write is saved as a versioned snapshot for rollback unless `noGit` is set. Parent directories are created as needed.";

const writeSchema = z.object({
  file_path: z
    .string()
    .describe("The absolute path to the file to write (will be overwritten if it exists)."),
  content: z
    .string()
    .describe("The text content to write to the file."),
  noGit: z
    .boolean()
    .optional()
    .describe("If true, skip automatic snapshot for this write. Use for temporary or intermediate files."),
});

export const writeTool = ToolMeta({ displayKeys: ["file_path"], showDiff: true, mutates: true, interactive: InteractiveType.ToolApproval, riskLevel: "medium", userFacingName: "Write" })(lcTool(
  async ({ file_path, content, noGit }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const opts = noGit ? { noGit: true } : undefined;
    const result = await writeFile(file_path, content, sid, opts);
    // Track for fast-resume (CC `extractReadFilesFromMessages` parity — Write
    // counts as access too, so the post-edit file content is re-attached).
    void import("@/services/read-state.js").then(({ recordAccess }) => recordAccess(sid, file_path));
    const snapPart = result.snapshotVersion !== undefined
      ? `snapshot: v${result.snapshotVersion} (sha1=${result.snapshotHash?.slice(0, 8)})`
      : "snapshot: skipped (noGit)";
    return `[WRITE OK] ${file_path}\n` +
      `mode: overwrite\n` +
      `lines: ${result.oldTotalLines} → ${result.newTotalLines} | bytes: ${result.contentBytes}\n` +
      `${snapPart}\n\n` +
      result.diff;
  },
  {
    name: "write",
    description: WRITE_DESCRIPTION,
    schema: writeSchema,
  },
));

// --- Edit tool (CC FileEditTool/prompt.ts + utils.ts) --- exact string
// replacement with quote normalisation. Replaces the old line-range `update`
// — the new semantics mirror CC: identify the target by its surrounding text,
// not by line numbers (no more stale-line drift).
//
// `findActualString` matches the model's `old_string` against the on-disk
// file, falling back to normalised curly→straight quote comparison so a
// model that's been trained on straight quotes can still target curly-quoted
// source. `preserveQuoteStyle` mirrors the same normalisation back into
// `new_string` so a swap inside curly-quoted prose stays curly-quoted.

const LEFT_SINGLE_CURLY_QUOTE = "‘";
const RIGHT_SINGLE_CURLY_QUOTE = "’";
const LEFT_DOUBLE_CURLY_QUOTE = "“";
const RIGHT_DOUBLE_CURLY_QUOTE = "”";

function normalizeQuotes(s: string): string {
  return s
    .replaceAll(LEFT_SINGLE_CURLY_QUOTE, "'")
    .replaceAll(RIGHT_SINGLE_CURLY_QUOTE, "'")
    .replaceAll(LEFT_DOUBLE_CURLY_QUOTE, '"')
    .replaceAll(RIGHT_DOUBLE_CURLY_QUOTE, '"');
}

/** Match `searchString` inside `fileContent`. Exact first, then with curly-quote
 *  normalisation (so the model can target prose written with `"…"` even when
 *  it sees only straight quotes). Returns the actual substring in fileContent
 *  that matches, including the original quote characters, so the caller can
 *  splice the on-disk bytes back in unchanged. */
function findActualString(fileContent: string, searchString: string): string | null {
  if (fileContent.includes(searchString)) return searchString;
  const normalizedSearch = normalizeQuotes(searchString);
  const normalizedFile = normalizeQuotes(fileContent);
  const idx = normalizedFile.indexOf(normalizedSearch);
  if (idx === -1) return null;
  return fileContent.substring(idx, idx + searchString.length);
}

const OPENING_CONTEXT = new Set([" ", "\t", "\n", "\r", "(", "[", "{", "—", "–"]);
function isOpeningContext(chars: string[], index: number): boolean {
  if (index === 0) return true;
  const prev = chars[index - 1];
  return prev !== undefined && OPENING_CONTEXT.has(prev);
}

function applyCurlyDoubleQuotes(s: string): string {
  const chars = [...s];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '"') out.push(isOpeningContext(chars, i) ? LEFT_DOUBLE_CURLY_QUOTE : RIGHT_DOUBLE_CURLY_QUOTE);
    else out.push(chars[i]!);
  }
  return out.join("");
}

function applyCurlySingleQuotes(s: string): string {
  const chars = [...s];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "'") { out.push(chars[i]!); continue; }
    const prev = i > 0 ? chars[i - 1] : undefined;
    const next = i < chars.length - 1 ? chars[i + 1] : undefined;
    const prevIsLetter = prev !== undefined && /\p{L}/u.test(prev);
    const nextIsLetter = next !== undefined && /\p{L}/u.test(next);
    if (prevIsLetter && nextIsLetter) {
      // Apostrophe in a contraction — right single curly.
      out.push(RIGHT_SINGLE_CURLY_QUOTE);
    } else {
      out.push(isOpeningContext(chars, i) ? LEFT_SINGLE_CURLY_QUOTE : RIGHT_SINGLE_CURLY_QUOTE);
    }
  }
  return out.join("");
}

/** When old_string was found via quote normalisation, apply the same
 *  curly-quote style to new_string so the edit preserves typography. */
function preserveQuoteStyle(oldString: string, actualOldString: string, newString: string): string {
  if (oldString === actualOldString) return newString;
  const hasDouble = actualOldString.includes(LEFT_DOUBLE_CURLY_QUOTE) || actualOldString.includes(RIGHT_DOUBLE_CURLY_QUOTE);
  const hasSingle = actualOldString.includes(LEFT_SINGLE_CURLY_QUOTE) || actualOldString.includes(RIGHT_SINGLE_CURLY_QUOTE);
  let r = newString;
  if (hasDouble) r = applyCurlyDoubleQuotes(r);
  if (hasSingle) r = applyCurlySingleQuotes(r);
  return r;
}

const EDIT_DESCRIPTION =
  "Performs exact string replacements in files.\n\n" +
  "Usage:\n" +
  "- You must use your `Read` tool at least once in the conversation before editing. This tool will error if you attempt an edit without reading the file.\n" +
  "- When editing text from Read tool output, ensure you preserve the exact indentation (tabs/spaces) as it appears AFTER the line number prefix. The line number prefix format is: line number + tab. Everything after that is the actual file content to match. Never include any part of the line number prefix in the old_string or new_string.\n" +
  "- ALWAYS prefer editing existing files in the codebase. NEVER write new files unless explicitly required.\n" +
  "- Only use emojis if the user explicitly requests it. Avoid adding emojis to files unless asked.\n" +
  "- The edit will FAIL if `old_string` is not unique in the file. Either provide a larger string with more surrounding context to make it unique or use `replace_all` to change every instance of `old_string`.\n" +
  "- Use `replace_all` for replacing and renaming strings across the file. This parameter is useful if you want to rename a variable for instance.";

const editSchema = z.object({
  file_path: z.string().describe("The absolute path to the file to modify."),
  old_string: z.string().describe("The text to replace in the file. Must be unique unless replace_all is used."),
  new_string: z.string().describe("The text to replace it with."),
  replace_all: z.boolean().optional().default(false).describe("Replace all occurrences of old_string in the file (default false — fail on non-unique match)."),
  noGit: z.boolean().optional().describe("If true, skip snapshot for this edit."),
});

export const editTool = ToolMeta({ displayKeys: ["file_path"], showDiff: true, mutates: true, interactive: InteractiveType.ToolApproval, riskLevel: "medium", userFacingName: "Edit" })(lcTool(
  async ({ file_path, old_string, new_string, replace_all, noGit }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    let oldContent: string;
    try {
      oldContent = fs.readFileSync(resolve(file_path), "utf-8");
    } catch {
      return `Error: file not found: ${file_path}. Use Read first.`;
    }
    const actual = findActualString(oldContent, old_string);
    if (actual === null) {
      return `Error: \`old_string\` not found in ${file_path}. Re-read the file to ensure the substring is current.`;
    }
    if (!replace_all) {
      const occurrences = (oldContent.match(new RegExp(escapeRegExp(actual), "g")) ?? []).length;
      if (occurrences > 1) return `Error: \`old_string\` is not unique in ${file_path} (matched ${occurrences} times). Provide more context or set \`replace_all: true\`.`;
    }
    const finalNew = preserveQuoteStyle(old_string, actual, new_string);
    const next = replace_all
      ? oldContent.split(actual).join(finalNew)
      : oldContent.replace(actual, finalNew);
    // Reuse the existing overwrite path — full-file snapshot / diff / line-ending
    // normalisation all live in filesystem.writeFile.
    const opts = noGit ? { noGit: true } : undefined;
    const result = await writeFile(file_path, next, sid, opts);
    // Track for fast-resume (CC `extractReadFilesFromMessages` parity — Edit
    // counts as access too, post-edit content re-attached after compaction).
    void import("@/services/read-state.js").then(({ recordAccess }) => recordAccess(sid, file_path));
    return `[EDIT OK] ${file_path}\n` +
      `mode: ${replace_all ? "replace_all" : "replace"}\n` +
      `lines: ${result.oldTotalLines} → ${result.newTotalLines} | bytes: ${result.contentBytes}\n` +
      (result.snapshotVersion !== undefined
        ? `snapshot: v${result.snapshotVersion} (sha1=${result.snapshotHash?.slice(0, 8)})\n`
        : "snapshot: skipped (noGit)\n") +
      "\n" + result.diff;
  },
  {
    name: "edit",
    description: EDIT_DESCRIPTION,
    schema: editSchema,
  },
));

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Backwards-compat shim: the line-range `update` semantics are gone in favour
 *  of CC `edit`. This thin wrapper accepts `update`-shaped args and adapts.
 *  Kept for the transition window; LLM is steered to `edit` by the bash
 *  description and the AskUserQuestion prefs. */
export const updateTool = ToolMeta({ displayKeys: ["file_path"], showDiff: true, mutates: true, interactive: InteractiveType.ToolApproval, riskLevel: "medium", userFacingName: "Update (deprecated)" })(lcTool(
  async (legacy: any, config?: any) => {
    // Map legacy `update` → `edit`. The line-range callers had no concept of
    // a unique anchor, so we degrade: read the file, splice in the content
    // at the requested line indices, write back. This is closest in spirit
    // to the old behaviour; the model should be steered to `edit`.
    const { path, file_path: fp, content, startLine = 0, lines = 0, noGit } = legacy;
    const file_path = fp ?? path;
    if (typeof file_path !== "string" || typeof content !== "string") {
      return `Error: \`update\` is deprecated; use \`edit(old_string, new_string)\`.`;
    }
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const opts = { startLine, lines, ...(noGit ? { noGit: true } : {}) };
    const result = await writeFile(file_path, content, sid, opts);
    return `[UPDATE OK (deprecated)] ${file_path}\n` +
      `mode: ${lines === 0 ? "insert" : "replace"} | startLine=${startLine} | lines=${lines}\n` +
      `next-edit reminder: line indices drift after every edit — switch to \`edit(old_string, new_string)\` for stable anchors.\n\n` +
      result.diff;
  },
  {
    name: "update",
    description: "DEPRECATED — use the `edit` tool. The new tool replaces an exact text match (old_string / new_string / replace_all) and survives line drift. This line-range shim is kept only for back-compat with persisted plans; new calls should use `edit`.",
    schema: z.object({
      path: z.string().optional().describe("DEPRECATED: prefer `file_path`."),
      file_path: z.string().optional().describe("Absolute path to the file."),
      content: z.string().describe("New content."),
      startLine: z.number().int().min(0).default(0).describe("0-based line index where the edit begins."),
      lines: z.number().int().min(0).default(0).describe("Lines to replace; 0 = insert."),
      noGit: z.boolean().optional(),
    }),
  },
));

// --- Glob (CC GlobTool/prompt.ts) — fast file pattern matching, sorted by mtime ---
// Internal shim that delegates to the local fast-glob binding + filesystem.listFiles
// (which already excludes node_modules/.git). Sort by mtime desc so newest files surface.
const GLOB_DESCRIPTION =
  "- Fast file pattern matching tool that works with any codebase size\n" +
  "- Supports glob patterns like \"**/*.js\" or \"src/**/*.ts\"\n" +
  "- Returns matching file paths sorted by modification time\n" +
  "- Use this tool when you need to find files by name patterns\n" +
  "- When you are doing an open ended search that may require multiple rounds of globbing and grepping, use the Agent tool instead";

const globSchema = z.object({
  pattern: z.string().describe("The glob pattern to match files against, e.g. \"**/*.js\" or \"src/**/*.ts\"."),
  path: z.string().optional().describe("The directory to search in. Defaults to the workspace root."),
});

export const globTool = ToolMeta({ displayKeys: ["pattern"], readOnly: true, userFacingName: "Glob" })(lcTool(
  async ({ pattern, path }) => {
    const cwd = path ?? process.cwd();
    const matched = await fg(pattern, {
      cwd: resolve(cwd),
      onlyFiles: true,
      dot: false,
      followSymbolicLinks: false,
      suppressErrors: true,
      ignore: ["**/node_modules/**", "**/.git/**"],
      absolute: false,
    });
    if (matched.length === 0) return "No files matched.";
    // mtime sort desc — newest wins. Cap to 200 to keep the tool result bounded.
    const stat = await Promise.all(
      matched.slice(0, 200).map(async (p) => {
        try {
          const s = await fs.promises.stat(resolve(cwd, p));
          return { p, mt: s.mtimeMs };
        } catch { return { p, mt: 0 }; }
      }),
    );
    stat.sort((a, b) => b.mt - a.mt);
    return stat.map((s) => s.p).join("\n");
  },
  {
    name: "glob",
    description: GLOB_DESCRIPTION,
    schema: globSchema,
  },
));

// --- Grep (CC GrepTool/prompt.ts) — ripgrep-backed content search ---
// Tries `rg` first (PATH binary), falls back to a Node walk if it's missing.
const GREP_DESCRIPTION =
  "A powerful search tool built on ripgrep\n\n" +
  "Usage:\n" +
  "- ALWAYS use Grep for search tasks. NEVER invoke `grep` or `rg` as a Bash command. The Grep tool has been optimized for correct permissions and access.\n" +
  "- Supports full regex syntax (e.g., \"log.*Error\", \"function\\s+\\w+\")\n" +
  "- Filter files with glob parameter (e.g., \"*.js\", \"**/*.tsx\") or type parameter (e.g., \"js\", \"py\", \"rust\")\n" +
  "- Output modes: \"content\" shows matching lines, \"files_with_matches\" shows only file paths (default), \"count\" shows match counts\n" +
  "- Pattern syntax: Uses ripgrep (not grep) - literal braces need escaping (use `interface\\{\\}` to find `interface{}` in Go code)\n" +
  "- Multiline matching: By default patterns match within single lines only. For cross-line patterns like `struct \\{[\\s\\S]*?field`, use `multiline: true`";

const grepSchema = z.object({
  pattern: z.string().describe("The regular expression pattern to search for."),
  path: z.string().optional().describe("File or directory to search in. Defaults to cwd."),
  glob: z.string().optional().describe("Glob pattern filter (e.g. \"*.js\")."),
  output_mode: z.enum(["content", "files_with_matches", "count"]).default("files_with_matches")
    .describe("content: lines with matches; files_with_matches: paths only (default); count: per-file counts."),
  "-A": z.number().int().min(0).optional().describe("Lines of context after each match."),
  "-B": z.number().int().min(0).optional().describe("Lines of context before each match."),
  "-C": z.number().int().min(0).optional().describe("Lines of context before and after each match."),
  "-i": z.boolean().optional().describe("Case-insensitive search."),
  head_limit: z.number().int().min(0).optional().describe("Cap on results (after filter). 0 = unlimited."),
  multiline: z.boolean().optional().describe("Allow patterns to span multiple lines."),
});

async function runRipgrep(args: string[], cwd: string): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolve) => {
    const child = spawn("rg", args, { cwd, shell: false });
    let stdout = "", stderr = "";
    child.stdout.on("data", (c) => { stdout += c.toString("utf-8"); });
    child.stderr.on("data", (c) => { stderr += c.toString("utf-8"); });
    child.on("error", () => resolve({ stdout, stderr: "rg not available", exitCode: null }));
    child.on("close", (code) => resolve({ stdout, stderr, exitCode: code }));
  });
}

export const grepTool = ToolMeta({ displayKeys: ["pattern"], readOnly: true, userFacingName: "Grep" })(lcTool(
  async (args: z.infer<typeof grepSchema>) => {
    const cwd = args.path ? resolve(args.path) : process.cwd();
    if (!(await pathExists(cwd))) return `Error: path not found: ${cwd}`;
    const rgArgs: string[] = [args.pattern];
    if (args.glob) rgArgs.push("--glob", args.glob);
    if (args["-A"]) rgArgs.push(`-A`, String(args["-A"]));
    if (args["-B"]) rgArgs.push(`-B`, String(args["-B"]));
    if (args["-C"]) rgArgs.push(`-C`, String(args["-C"]));
    if (args["-i"]) rgArgs.push("-i");
    if (args.multiline) rgArgs.push("--multiline", "--multiline-dotall");
    if (args.head_limit) rgArgs.push("--max-count", String(args.head_limit));
    if (args.output_mode === "files_with_matches") rgArgs.push("-l");
    else if (args.output_mode === "count") rgArgs.push("-c");
    else rgArgs.push("-n"); // content: show line numbers
    rgArgs.push("."); // cwd

    const r = await runRipgrep(rgArgs, cwd);
    let out = r.stdout.trim();
    if (r.exitCode === null) {
      // rg missing — JS fallback path: walk files, line-scan with regex.
      out = (await jsGrepFallback(args, cwd)).trim();
    } else if (r.exitCode === 1 && !out) {
      return `No matches for "${args.pattern}".`;
    } else if (r.exitCode && r.exitCode > 1 && !out) {
      // rg error other than "no matches" — surface stderr
      return `rg error: ${r.stderr.trim() || `exit ${r.exitCode}`}`;
    }
    if (!out) return `No matches for "${args.pattern}".`;
    return out;
  },
  {
    name: "grep",
    description: GREP_DESCRIPTION,
    schema: grepSchema,
  },
));

// JS fallback when ripgrep isn't installed. Slow but correct.
async function jsGrepFallback(args: z.infer<typeof grepSchema>, cwd: string): Promise<string> {
  const globRe = args.glob ? new RegExp(globToRegex(args.glob)) : null;
  const re = new RegExp(args.pattern, args["-i"] ? "i" : "");
  const ctxA = args["-A"] ?? args["-C"] ?? 0;
  const ctxB = args["-B"] ?? args["-C"] ?? 0;
  const limit = args.head_limit ?? 0;
  const files = await fg("**/*", { cwd, onlyFiles: true, dot: false, suppressErrors: true, ignore: ["**/node_modules/**", "**/.git/**"] });
  const lines: string[] = [];
  let count = 0;
  for (const rel of files) {
    if (globRe && !globRe.test(rel)) continue;
    let text: string;
    try { text = (await fs.promises.readFile(resolve(cwd, rel), "utf-8")); } catch { continue; }
    if (args.output_mode === "files_with_matches") {
      if (re.test(text)) { lines.push(rel); if (limit && ++count >= limit) break; }
      continue;
    }
    const fileLines = text.split("\n");
    let fileCount = 0;
    for (let i = 0; i < fileLines.length; i++) {
      if (!re.test(fileLines[i])) continue;
      fileCount++;
      if (args.output_mode === "count") continue;
      const start = Math.max(0, i - ctxB);
      const end = Math.min(fileLines.length, i + ctxA + 1);
      for (let k = start; k < end; k++) lines.push(`${rel}:${k + 1}:${fileLines[k]}`);
      lines.push("--");
    }
    if (args.output_mode === "count" && fileCount) lines.push(`${rel}:${fileCount}`);
    if (limit && ++count >= limit) break;
  }
  return lines.join("\n");
}

function globToRegex(g: string): RegExp {
  // Tiny glob→regex: * → [^/]*, ? → [^/], ** → .*, escape the rest.
  let r = "";
  for (const ch of g) {
    if (ch === "*") r += "[^/]*";
    else if (ch === "?") r += "[^/]";
    else if (/[.+^$|(){}\\]/.test(ch)) r += "\\" + ch;
    else r += ch;
  }
  return new RegExp("^" + r + "$");
}

async function pathExists(p: string): Promise<boolean> {
  try { await fs.promises.access(p); return true; } catch { return false; }
}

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
    const existing = await getCronJob(id);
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
    const { recordSkillUsage } = await import("@/services/skill-usage.js");
    recordSkillUsage(name);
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
// CC-parity AskUserQuestion: the model passes a `questions` array (1–4),
// each with its own option set + multiSelect toggle. Matches the upstream
// `AskUserQuestionTool` schema verbatim — no legacy `{message, options}`
// fallback. The resume value is a `questionText → answer` record
// (multi-select answers comma-joined), matching CC's
// AskUserQuestionTool result contract.
export const askTool = ToolMeta({ displayKeys: ["message"], interactive: InteractiveType.Ask, readOnly: true })(lcTool(
  async (input: {
    questions: Array<{ question: string; header: string; options: Array<{ label: string; description?: string; preview?: string }>; multiSelect?: boolean }>;
  }) => {
    const qs = input.questions;
    const reply = interrupt({ type: "ask", questions: qs }) as { answers?: Record<string, string> } | undefined;
    const answers = reply?.answers ?? {};
    // Format as `"question"\n  "answer"` lines (CC's mapToolResultToToolResultBlockParam).
    // Unanswered questions surface as a bare marker so the model sees the gap.
    return qs
      .map((q) => {
        const a = answers[q.question];
        return a != null && a !== "" ? `"${q.question}"\n  "${a}"` : `"${q.question}"\n  (no answer)`;
      })
      .join("\n");
  },
  {
    name: "ask",
    description:
      "Ask the user a question. Pass `questions` (1–4), each with a short `header` (tab label), 2–4 `options` " +
      "(each `{label, description?, preview?}`), and a `multiSelect` flag. Answers come back as a " +
      "`question → answer` map; multi-select answers are comma-joined. Use this when you need human input " +
      "before proceeding: confirming destructive actions, choosing between approaches, clarifying " +
      "ambiguous requests. Prefer passing multiple questions at once when several independent decisions " +
      "are needed at the same time.",
    schema: z.object({
      questions: z.array(z.object({
        question: z.string().describe("The full question text. Also the key the answer is returned under."),
        header: z.string().describe("Short tab label for this question (≤ a few words)."),
        options: z.array(z.object({
          label: z.string(),
          description: z.string().optional(),
          preview: z.string().optional(),
        })).min(2).max(4),
        multiSelect: z.boolean().optional(),
      })).min(1).max(4),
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
    const current = await getPersona(personaId);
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
    await writePersona(updated);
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

export const tools: StructuredTool[] = [bashTool, bashOutputTool, readTool, writeTool, editTool, updateTool, globTool, grepTool, memoryTool, sessionSearchTool, cronListTool, cronAddTool, cronRemoveTool, taskListTool, taskAddTool, taskRemoveTool, subagentTool, skillTool, askTool, webSearchTool, editPersonaTool, enterPlanModeTool, exitPlanModeTool];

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
  const { name, description, schema } = extractToolMeta(def);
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
