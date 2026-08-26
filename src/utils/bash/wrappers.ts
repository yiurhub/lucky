/** Safe-wrapper stripping verbatim-ported from Claude-Code/src/tools/BashTool/bashPermissions.ts.
 *  Used by the bash approval gate so a `FOO=bar cmd`, `nohup cmd`,
 *  `timeout 5 cmd`, `nice -n 5 cmd`, `time cmd`, `stdbuf -o0 cmd` form
 *  evaluates the inner `cmd` (not the wrapper). Without this:
 *    - `FOO=bar rm -rf /` with Bash(rm:*) deny → ask (FOO=bar strips to rm → deny match)
 *    - `nohup ls` with Bash(ls:*) allow → auto-allowed at the wrapper level
 *  Two phases:
 *    1. strip leading SAFE_ENV_VARS (VAR=val cmd) — bash treats these as
 *       shell-level assignments that don't change the command.
 *    2. strip SAFE_WRAPPER_PATTERNS in order — wrapper commands use execvp,
 *       so VAR=val after a wrapper is the COMMAND, not an env var. Keeping
 *       env stripping out of phase 2 mirrors CC's HackerOne #3543050 fix.
 *
 *  Out of scope:
 *    - ant-only env vars (USER_TYPE=ant) — lucky has no org variant
 *    - getSimpleCommandPrefix / suggestionForExactCommand — the UI-prefix
 *      helpers, not used in the read-only fast-path */

/** BARE_SHELL_PREFIXES verbatim from CC bashPermissions.ts:196-226 — shell
 *  binaries and exec wrappers. Used to short-circuit the read-only regex
 *  match when the base command is one of these (otherwise `bash -c "rm -rf /"`
 *  would parse as a `bash` invocation, bypassing the rm deny rule). */
export const BARE_SHELL_PREFIXES: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'csh',
  'tcsh',
  'ksh',
  'dash',
  'cmd',
  'powershell',
  'pwsh',
  // wrappers that exec their args as a command
  'env',
  'xargs',
  // privilege escalation / RCE wrappers (CC strips these in checkSemantics)
  'nice',
  'stdbuf',
  'nohup',
  'timeout',
  'time',
  'sudo',
  'doas',
  'pkexec',
]);

/** SAFE_ENV_VARS verbatim from CC bashPermissions.ts:378-430 — env vars that
 *  are safe to strip from a command prefix because they CANNOT execute code
 *  or load libraries. Strictly NO PATH / LD_PRELOAD / PYTHONPATH / NODE_OPTIONS
 *  / SHELL / BASH_ENV (CC comment at ~:371-376 explains why). */
export const SAFE_ENV_VARS: ReadonlySet<string> = new Set([
  // Go - build/runtime settings only
  'GOEXPERIMENT',
  'GOOS',
  'GOARCH',
  'CGO_ENABLED',
  'GO111MODULE',
  // Rust - logging/debugging only
  'RUST_BACKTRACE',
  'RUST_LOG',
  // Node - environment name only (not NODE_OPTIONS!)
  'NODE_ENV',
  // Python - behavior flags only (not PYTHONPATH!)
  'PYTHONUNBUFFERED',
  'PYTHONDONTWRITEBYTECODE',
  // Pytest - test configuration
  'PYTEST_DISABLE_PLUGIN_AUTOLOAD',
  'PYTEST_DEBUG',
  // API keys and authentication
  'ANTHROPIC_API_KEY',
  // Locale and character encoding
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'LC_TIME',
  'CHARSET',
  // Terminal and display
  'TERM',
  'COLORTERM',
  'NO_COLOR',
  'FORCE_COLOR',
  'TZ',
  // Color configuration for various tools
  'LS_COLORS',
  'LSCOLORS',
  'GREP_COLOR',
  'GREP_COLORS',
  'GCC_COLORS',
  // Display formatting
  'TIME_STYLE',
  'BLOCK_SIZE',
  'BLOCKSIZE',
]);

/** Wrappers in scope of stripping — verbatim from CC bashPermissions.ts:532-560.
 *  Each pattern MUST consume its own trailing whitespace + any required
 *  args so the next iteration sees a clean command boundary. Use [ \t]+
 *  (horizontal whitespace only) — \s would match \n/\r, which bash treats
 *  as command separators and would let us strip across them. */
const SAFE_WRAPPER_PATTERNS: ReadonlyArray<RegExp> = [
  // timeout: full GNU flag allowlist (--foreground / --preserve-status /
  // --verbose are no-arg; --kill-after / --signal take fused or
  // space-separated values; -v no-arg; -k/-s with fused or space value).
  // Values restricted to [A-Za-z0-9_.+-] so `timeout -k$(id) 10 ls` does NOT
  // strip. (CC bashPermissions.ts:617-620 documents the same allowlist.)
  /^timeout[ \t]+(?:(?:--(?:foreground|preserve-status|verbose)|--(?:kill-after|signal)=[A-Za-z0-9_.+-]+|--(?:kill-after|signal)[ \t]+[A-Za-z0-9_.+-]+|-v|-[ks][ \t]+[A-Za-z0-9_.+-]+|-[ks][A-Za-z0-9_.+-]+)[ \t]+)*(?:--[ \t]+)?\d+(?:\.\d+)?[smhd]?[ \t]+/,
  /^time[ \t]+(?:--[ \t]+)?/,
  /^nice(?:[ \t]+-n[ \t]+-?\d+|[ \t]+-\d+)?[ \t]+(?:--[ \t]+)?/,
  /^stdbuf(?:[ \t]+-[ioe][LN0-9]+)+[ \t]+(?:--[ \t]+)?/,
  /^nohup[ \t]+(?:--[ \t]+)?/,
];

/** ENV_VAR_PATTERN verbatim from CC bashPermissions.ts:575 — `^VAR=val `
 *  where the value is restricted to safe punctuation. Trailing whitespace is
 *  horizontal only (see above). */
const ENV_VAR_PATTERN = /^([A-Za-z_][A-Za-z0-9_]*)=([A-Za-z0-9_./:-]+)[ \t]+/;

/** Comment-line stripping — drop a leading `# …\n` block before pattern
 *  matching so `  # rm -rf /\nrm` doesn't evaluate to `rm` after the comment
 *  disappears mid-pass. Verbatim from CC bashPermissions.ts stripCommentLines. */
function stripCommentLines(input: string): string {
  let out = '';
  let atLineStart = true;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (atLineStart && (ch === ' ' || ch === '\t')) {
      out += ch;
      continue;
    }
    if (atLineStart && ch === '#') {
      while (i < input.length && input[i] !== '\n') i++;
      if (i < input.length) {
        out += '\n';
      }
      atLineStart = true;
      continue;
    }
    atLineStart = ch === '\n';
    out += ch;
  }
  return out;
}

/** Strip leading safe env-var assignments + safe wrapper commands. Phase 1
 *  strips env vars + comments only; phase 2 strips wrappers + comments only.
 *  Verbatim algorithm from CC bashPermissions.ts:524-615. */
export function stripSafeWrappers(command: string): string {
  let stripped = command;
  let previous = '';
  // Phase 1: env vars + comments
  while (stripped !== previous) {
    previous = stripped;
    stripped = stripCommentLines(stripped);
    const envMatch = stripped.match(ENV_VAR_PATTERN);
    if (envMatch) {
      const varName = envMatch[1]!;
      if (SAFE_ENV_VARS.has(varName)) {
        stripped = stripped.replace(ENV_VAR_PATTERN, '');
      }
    }
  }
  // Phase 2: wrappers + comments (NOT env vars — see header)
  previous = '';
  while (stripped !== previous) {
    previous = stripped;
    stripped = stripCommentLines(stripped);
    for (const pattern of SAFE_WRAPPER_PATTERNS) {
      stripped = stripped.replace(pattern, '');
    }
  }
  return stripped.trim();
}

/** Returns true iff the command (after stripping) starts with one of the
 *  BARE_SHELL_PREFIXES — meaning the shell will interpret it as launching a
 *  nested shell or exec wrapper, not a direct command. The approval gate
 *  uses this to avoid auto-allowing `bash -c "rm -rf /"` because the prefix
 *  is `bash` (read-only? no — but neither is the wrapped payload). */
export function startsWithBareShellPrefix(stripped: string): boolean {
  const first = stripped.trimStart().split(/\s+/)[0] ?? '';
  return BARE_SHELL_PREFIXES.has(first);
}
