/** CLI-agent spawn layer — the process half of the ACP CLI proxy. Turns a
 *  `CliSpawnSpec` (the persisted `cli` block on an acp AgentDef) into a live
 *  child process with piped stdio, reusing the backend's Windows conventions
 *  (`.cmd` shim wrapping + MSYS env so git-bash-hosted CLIs don't mangle
 *  args). The ACP protocol layer (`@/agents/acp`) wraps the resulting
 *  stdio in the Agent Client Protocol client. */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { winResolveCommand } from "@/services/mcp/index.js";
import { getLuckyDir } from "@/config/index.js";
import { MSYS_ENV } from "@/agents/tools/bash/shell.js";
import logger from "@/utils/logger.js";

const log = logger("cc-cli");

/** Spawn spec persisted on an acp AgentDef. `command` + `args` name the CLI
 *  (e.g. `claude`, `codex`, or any ACP-speaking binary); `env`/`cwd` are
 *  optional overrides merged at spawn time. Mirrors AionUi's custom-agent
 *  command/args/env model (agentTypes.ts CustomAgentDraft). */
export interface CliSpawnSpec {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface CliProcessEntry {
  child: ChildProcessWithoutNullStreams;
  /** Resolved once the child exits (or errors). Settles exactly once. */
  exit: Promise<void>;
  /** True when we asked the child to die (delete / shutdown / failed spawn
   *  teardown) as opposed to it exiting on its own. */
  killedByUs: boolean;
  /** Resolves with the first spawn error (e.g. ENOENT for a missing binary),
   *  or null if the child spawned cleanly. Lets callers classify a failed
   *  launch as "command missing" instead of a generic ACP failure. */
  spawnError: Promise<NodeJS.ErrnoException | null>;
}

/** Resolve the spawn argv for a spec on this platform. On Windows a bare
 *  name like `claude` is a `.cmd` shim — child_process cannot resolve it with
 *  `shell:false`, so wrap in `cmd /d /s /c` exactly like the MCP layer does
 *  for stdio servers. */
export function resolveSpawnArgv(spec: CliSpawnSpec): { command: string; args: string[] } {
  return winResolveCommand(spec.command, spec.args ?? []);
}

/** Spawn the CLI agent process with piped stdio. The ACP client consumes
 *  `child.stdout`/`child.stdin`; stderr is left piped (read by the session
 *  wrapper for diagnostics). cwd defaults to the lucky root. */
export function spawnCli(spec: CliSpawnSpec): CliProcessEntry {
  const { command, args } = resolveSpawnArgv(spec);
  const cwd = spec.cwd ? expandTilde(spec.cwd) : getLuckyDir();
  const child = spawn(command, args, {
    shell: false,
    windowsHide: true,
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...MSYS_ENV, ...spec.env },
  }) as ChildProcessWithoutNullStreams;

  let spawnErrorResolve!: (e: NodeJS.ErrnoException | null) => void;
  const spawnError = new Promise<NodeJS.ErrnoException | null>((resolve) => { spawnErrorResolve = resolve; });
  const entry: CliProcessEntry = {
    child,
    killedByUs: false,
    spawnError,
    exit: new Promise<void>((resolve) => {
      const done = (): void => { entry.killedByUs = false; resolve(); };
      child.once("exit", done);
      child.once("error", () => done());
    }),
  };
  child.on("error", (e: NodeJS.ErrnoException) => {
    // ENOENT (command not found) is surfaced by the caller's probe path as
    // a `fail_cli` step; other spawn errors are logged here.
    spawnErrorResolve(e);
    log.warn({ command, err: e?.message }, "cli agent spawn error");
  });
  // If no spawn error arrives within the handshake window, treat as clean.
  setTimeout(() => spawnErrorResolve(null), 1_000).unref();
  log.info({ command, args, cwd }, "cli agent spawned");
  return entry;
}

/** Expand a leading `~` to the user's home dir (mirrors shell.ts expandHome). */
function expandTilde(input: string): string {
  const home = (process.env.USERPROFILE || process.env.HOME || "").replace(/\\/g, "/");
  return input.replace(/^~(?=\/|\\|$)/, home || "");
}
