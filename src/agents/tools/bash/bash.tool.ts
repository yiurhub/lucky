// `bash` + `bash_output` — foreground command execution and the background
// task poll/kill companion. The execution engine lives in ./shell.ts; this
// file is just the LangChain tool wrappers + their schemas/prompt text.
import { z } from 'zod';
import { lcTool, ToolMeta, InteractiveType } from '@/agents/core/tool.js';
import { DEFAULT_SESSION } from '@/agents/core/state.js';
import { decodeBuffer } from '@/utils/bash/decode.js';
import { loadConfig } from '@/config/index.js';
import { isDestructiveCommand } from '@/services/checkpoints/checkpoint-manager.js';
import {
  runShell,
  spawnBackground,
  getBgTask,
  killBgTask,
  expandHome,
  BASH_TIMEOUT_DEFAULT,
  BASH_TIMEOUT_MAX,
  type BgTask,
} from './shell.js';

/** CC BashTool/prompt.ts getSimplePrompt verbatim (the external user-facing variant;
 *  the ant-native / undercover / sandbox variant is intentionally not ported — lucky
 *  has no `bun:bundle` runtime and no per-uid sandboxing). The description steers
 *  the model AWAY from find/grep/cat/head/tail/sed/awk/echo and TOWARD Glob/Grep/Read/Edit/Write. */
const BASH_DESCRIPTION =
  'Executes a given bash command and returns its output.\n\n' +
  "The working directory persists between commands, but shell state does not. The shell environment is initialized from the user's profile (bash or zsh).\n\n" +
  'IMPORTANT: Avoid using this tool to run `find`, `grep`, `cat`, `head`, `tail`, `sed`, `awk`, or `echo` commands, unless explicitly instructed or after you have verified that a dedicated tool cannot accomplish your task. Instead, use the appropriate dedicated tool as this will provide a much better experience for the user:\n' +
  '- File search: Use Glob (NOT find or ls)\n' +
  '- Content search: Use Grep (NOT grep or rg)\n' +
  '- Read files: Use Read (NOT cat/head/tail)\n' +
  '- Edit files: Use Edit (NOT sed/awk)\n' +
  '- Write files: Use Write (NOT echo >/cat <<EOF)\n' +
  '- Communication: Output text directly (NOT echo/printf)\n\n' +
  "While the Bash tool can do similar things, it's better to use the built-in tools as they provide a much better user experience and make it easier to review tool calls and give permission.\n\n" +
  '# Instructions\n' +
  '- If your command will create new directories or files, first use this tool to run `ls` to verify the parent directory exists and is the correct location.\n' +
  '- Always quote file paths that contain spaces with double quotes in your command (e.g. cd "path with spaces/file.txt")\n' +
  '- Try to maintain your current working directory throughout the session by using absolute paths and avoiding usage of `cd`. You may use `cd` if the User explicitly requests it.\n' +
  `You may specify an optional timeout in milliseconds (up to ${BASH_TIMEOUT_MAX}ms / ${BASH_TIMEOUT_MAX / 60000} minutes). By default, your command will timeout after ${BASH_TIMEOUT_DEFAULT}ms (${BASH_TIMEOUT_DEFAULT / 60000} minutes).\n` +
  "You can use the `run_in_background` parameter to run the command in the background. Only use this if you don't need the result immediately and are OK being notified when the command completes later. You do not need to check the output right away - you'll be notified when it finishes. You do not need to use '&' at the end of the command when you use this parameter.\n" +
  '- When issuing multiple commands:\n' +
  '  - If the commands are independent and can run in parallel, make multiple Bash tool calls in a single message. Example: if you need to run "git status" and "git diff", send a single message with two Bash tool calls in parallel.\n' +
  "  - If the commands depend on each other and must run sequentially, use a single Bash call with '&&' to chain them together.\n" +
  "- Use ';' only when you need to run commands sequentially but don't care if earlier commands fail.\n" +
  '- DO NOT use newlines to separate commands (newlines are ok in quoted strings).\n' +
  '- For git commands:\n' +
  '  - Prefer to create a new commit rather than amending an existing commit.\n' +
  '  - Before running destructive operations (e.g. git reset --hard, git push --force, git checkout --), consider whether there is a safer alternative that achieves the same goal. Only use destructive operations when they are truly the best approach.\n' +
  '  - Never skip hooks (--no-verify) or bypass signing (--no-gpg-sign, -c commit.gpgsign=false) unless the user has explicitly asked for it. If a hook fails, investigate and fix the underlying issue.\n' +
  '- Avoid unnecessary `sleep` commands:\n' +
  '  - Do not sleep between commands that can run immediately — just run them.\n' +
  '  - If your command is long running and you would like to be notified when it finishes — use `run_in_background`. No sleep needed.\n' +
  '  - Do not retry failing commands in a sleep loop — diagnose the root cause.\n' +
  '  - If waiting for a background task you started with `run_in_background`, you will be notified when it completes — do not poll.\n';

const bashSchema = z.object({
  command: z
    .string()
    .describe(
      "The shell command to execute. Can include pipes / redirects / chaining operators (e.g. `cd dir && build && test`). Must be self-contained. `~` expands to the user's home directory on every platform. Avoid interactive or long-running commands (browser automation, external URLs, GUI apps, installs/builds, servers, watchers, daemons) unless you set `run_in_background`. For scheduling use cron_create, not bash with sleep."
    ),
  timeout: z
    .number()
    .int()
    .min(1000)
    .max(BASH_TIMEOUT_MAX)
    .optional()
    .describe(
      `Maximum execution time in milliseconds before SIGTERM. Defaults to ${BASH_TIMEOUT_DEFAULT / 1000}s, max ${BASH_TIMEOUT_MAX / 1000}s. Ignored when \`run_in_background: true\`.`
    ),
  description: z.string().optional().describe('Short label describing what the command does. Surfaced in the UI.'),
  cwd: z
    .string()
    .optional()
    .describe('Working directory for the command. `~` is expanded. Defaults to the process cwd.'),
  run_in_background: z
    .boolean()
    .optional()
    .describe(
      "If true, spawn the command detached and return a task id immediately. Output streams live via the `bg:task:output` event (consumed by the WS bridge → frontend); use `bash_output(id='<id>')` to poll, action='kill' to terminate. Use this for any command that blocks until an external/GUI process resolves — browser automation, external URLs, GUI apps, installs/builds, servers, watchers, daemons."
    ),
});

export const bashTool = ToolMeta({
  displayKeys: ['command'],
  timing: true,
  interactive: InteractiveType.ToolApproval,
  riskLevel: 'high',
})(
  lcTool(
    async (args: z.infer<typeof bashSchema>, config?: any) => {
      const command = args.command.trim();
      if (!command) return '(empty command)';
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;

      try {
        if (args.run_in_background) {
          const bgCwd = args.cwd ?? config?.configurable?.cwd;
          const id = spawnBackground([command], args.description, sid, bgCwd);
          return (
            `[BACKGROUND] Task started\n` +
            `id: ${id}\n` +
            `sessionId: ${sid}\n` +
            `command: ${command}\n` +
            (args.description ? `description: ${args.description}\n` : '') +
            `cwd: ${bgCwd ? expandHome(bgCwd) : process.cwd()}\n` +
            `Output streams live via bg:task:output; use bash_output(id='${id}') to poll, action='kill' to terminate.`
          );
        }

        const signal = config?.signal as AbortSignal | undefined;
        const timeoutMs = args.timeout ?? BASH_TIMEOUT_DEFAULT;
        // Transparent pre-command snapshot for destructive terminals (Hermes
        // checkpoint parity) — rm/cp/mv/redirects etc. A failed snapshot never
        // blocks the command.
        if (loadConfig().checkpoints?.enabled && isDestructiveCommand(command)) {
          try {
            const { getCheckpointManager } = await import('@/services/checkpoints/checkpoint-manager.js');
            const cwd = expandHome(args.cwd ?? config?.configurable?.cwd ?? process.cwd());
            await getCheckpointManager().ensureCheckpoint(cwd, `before terminal: ${command.slice(0, 60)}`);
          } catch {
            /* never block the command */
          }
        }
        const result = await runShell(command, { timeoutMs, signal, cwd: args.cwd ?? config?.configurable?.cwd });
        const parts = [result.stdout, result.stderr].filter(Boolean);
        const meta: string[] = [];
        if (result.exitCode !== 0) meta.push(`exit code: ${result.exitCode}`);
        if (result.signal) meta.push(`signal: ${result.signal}`);
        if (result.interrupted) meta.push('interrupted: true');
        const body = parts.join('\n') + (meta.length ? `\n[${meta.join(', ')}]` : '');
        return body || '(no output)';
      } catch (err) {
        console.error(`[bash] unexpected error: ${(err as Error).message}`);
        return `Tool error: ${(err as Error).message}`;
      }
    },
    {
      name: 'bash',
      description: BASH_DESCRIPTION,
      schema: bashSchema,
    }
  )
);

// --- bash_output: poll / kill background bash tasks ---
const bashOutputSchema = z.object({
  id: z.string().describe('Background task id returned by `bash` with `run_in_background: true`.'),
  action: z
    .enum(['output', 'kill', 'is_running'])
    .default('output')
    .describe(
      "'output' returns current stdout/stderr and status; " +
        "'kill' terminates the task (no-op if already finished); " +
        "'is_running' returns 'true' or 'false'."
    ),
});

export const bashOutputTool = ToolMeta({ displayKeys: ['id', 'action'], readOnly: true })(
  lcTool(
    async ({ id, action }: { id: string; action: 'output' | 'kill' | 'is_running' }, config?: any) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const entry: BgTask | null = getBgTask(id, sid);
      if (!entry) {
        // Don't distinguish "never existed" from "GC'd after TTL" / wrong
        // session — same operational consequence for the caller.
        return `No such background task: ${id}`;
      }

      if (action === 'is_running') {
        return entry.done ? 'false' : 'true';
      }

      if (action === 'kill') {
        const { ok, alreadyDone } = killBgTask(id, sid);
        if (alreadyDone) {
          const r = entry.result;
          return `Task ${id} already finished (exit code: ${r?.exitCode ?? '?'}${r?.signal ? `, signal: ${r.signal}` : ''}${r?.interrupted ? ', interrupted' : ''}). Nothing to kill.`;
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
      const cmdSummary = entry.commands.length === 1 ? entry.commands[0] : `${entry.commands.length} commands`;
      const statusLine = entry.done
        ? `[done | exit code: ${r?.exitCode ?? '?'}${r?.signal ? `, signal: ${r.signal}` : ''}${r?.interrupted ? ', interrupted' : ''} | command: ${cmdSummary} | ${entry.stdoutSeen} bytes stdout (${stdoutRetained} retained past cap), ${entry.stderrSeen} bytes stderr (${stderrRetained} retained past cap)]`
        : `[running | command: ${cmdSummary} | ${entry.stdoutSeen} bytes stdout (${stdoutRetained} retained past cap), ${entry.stderrSeen} bytes stderr so far]`;
      return `${statusLine}\n--- stdout ---\n${stdout || '(empty)'}\n--- stderr ---\n${stderr || '(empty)'}`;
    },
    {
      name: 'bash_output',
      description:
        'Poll or kill a background task started by `bash` with `run_in_background: true`. ' +
        "Three actions: 'output' (default) returns current stdout/stderr and a status header; " +
        "'kill' terminates the task with SIGTERM (5s SIGKILL escalation); " +
        "'is_running' returns a plain 'true'/'false'. Tasks are retained for 1h after completion; " +
        "after that the id is GC'd and this tool returns 'No such background task'.",
      schema: bashOutputSchema,
    }
  )
);
