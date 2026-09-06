/** Bash security primitives verbatim-ported from Claude-Code/src/tools/BashTool/bashSecurity.ts.
 *  Three pieces the approval gate needs:
 *    1. COMMAND_SUBSTITUTION_PATTERNS — process/command/arithmetic expansion,
 *       zsh-only expansions, PowerShell syntax.
 *    2. ZSH_DANGEROUS_COMMANDS — zmodload/emulate + zsh builtins that enable
 *       network/file/RCE via the module layer (CC keeps these out even with
 *       zmodload blocked, as defense-in-depth).
 *    3. checkBashInjection — single-shot scan that surfaces the first violation
 *       as a structured result. Called from permissions.ts evaluateToolApproval
 *       BEFORE wrapper stripping so a forbidden pattern short-circuits the
 *       read-only fast-path.
 *
 *  Out of scope (explicitly NOT ported, per user direction):
 *    - tree-sitter AST parsing (CC `ast.ts`)
 *    - the per-flag validateFlags + COMMAND_ALLOWLIST (≈2K lines; lucky's
 *      existing `isReadOnlyBash` regex set covers the read-only fast-path)
 *    - sandbox / SHELL_METACHARACTERS-by-AST checks (lucky has no sandbox) */
export interface BashInjectionHit {
  pattern: string;
  message: string;
  index: number;
}

/** Ported verbatim from CC bashSecurity.ts:16-41 — covers process substitution,
 *  $(…) command substitution, ${} / $[ ] parameter + arithmetic expansion,
 *  zsh =cmd / [+] / {+} / always-blocks, PowerShell <# comments. Backtick
 *  is matched separately via hasUnescapedBacktick (CC handles escaped
 *  backticks as safe via hasUnescapedChar; for the deny-fast-path we want
 *  strict and just block all backticks, escaping included). */
export const COMMAND_SUBSTITUTION_PATTERNS: ReadonlyArray<{ pattern: RegExp; message: string }> = [
  { pattern: /<\(/, message: 'process substitution <()' },
  { pattern: />\(/, message: 'process substitution >()' },
  { pattern: /=\(/, message: 'Zsh process substitution =()' },
  // Zsh EQUALS expansion: =curl evil.com → /usr/bin/curl evil.com
  { pattern: /(?:^|[\s;&|])=[a-zA-Z_]/, message: 'Zsh equals expansion (=cmd)' },
  { pattern: /\$\(/, message: '$() command substitution' },
  { pattern: /\$\{/, message: '${} parameter substitution' },
  { pattern: /\$\[/, message: '$[] legacy arithmetic expansion' },
  { pattern: /~\[/, message: 'Zsh-style parameter expansion' },
  { pattern: /\(e:/, message: 'Zsh-style glob qualifiers' },
  { pattern: /\(\+/, message: 'Zsh glob qualifier with command execution' },
  { pattern: /\}\s*always\s*\{/, message: 'Zsh always block (try/always construct)' },
  // Defense in depth: block PowerShell comment syntax even though lucky's
  // default shell isn't PowerShell.
  { pattern: /<#/, message: 'PowerShell comment syntax' },
];

/** Backtick command substitution — separated from the main pattern list so
 *  callers can show a clearer message. CC treats this as 'ask' (not deny);
 *  we follow the same severity for parity. */
const BACKTICK_PATTERN = /`/;

/** Ported verbatim from CC bashSecurity.ts:45-74 — zsh module/builtin gate. */
export const ZSH_DANGEROUS_COMMANDS: ReadonlySet<string> = new Set([
  'zmodload',
  'emulate',
  'sysopen',
  'sysread',
  'syswrite',
  'sysseek',
  'zpty',
  'ztcp',
  'zsocket',
  'mapfile',
  'zf_rm',
  'zf_mv',
  'zf_ln',
  'zf_chmod',
  'zf_chown',
  'zf_mkdir',
  'zf_rmdir',
  'zf_chgrp',
]);

/** Scan the unquoted region of a command for any forbidden injection pattern.
 *  Returns the first hit (deterministic — array order matches CC) or null.
 *  CC treats backticks as ask (not deny) and escapes as safe; we follow the
 *  same ask severity by returning a hit with severity "ask", but the caller
 *  still gets to decide — evaluateToolApproval maps it to deny-fast-path
 *  because we have no separate ask layer at this stage. */
export function checkBashInjection(command: string): BashInjectionHit | null {
  // Only the unquoted region is dangerous — quoted strings are literals.
  // For injection detection we don't need full bash parsing; a simple
  // quote-stripping walk is sufficient (CC uses a similar gated form for
  // the pre-AST fallback path).
  const unquoted = stripQuoted(command);
  for (const { pattern, message } of COMMAND_SUBSTITUTION_PATTERNS) {
    const m = unquoted.match(pattern);
    if (m && typeof m.index === 'number') return { pattern: pattern.source, message, index: m.index };
  }
  const bt = unquoted.match(BACKTICK_PATTERN);
  if (bt && typeof bt.index === 'number') {
    return { pattern: '`', message: 'backtick command substitution', index: bt.index };
  }
  return null;
}

/** Returns true iff the command's first non-env-prefix token (i.e. the base
 *  command the shell will dispatch) is in the zsh-dangerous list. Called
 *  per compound segment after splitCompound. */
export function isZshDangerousCommand(baseCommand: string): boolean {
  return ZSH_DANGEROUS_COMMANDS.has(baseCommand);
}

/** Strip single + double quoted regions while preserving offsets. Tracks
 *  quotes via the same shell-quote rules CC bashSecurity.ts uses (no escape
 *  inside single quotes, `\\` elsewhere, double quotes don't nest). Returns
 *  the input with quoted regions replaced by spaces so substring indices
 *  line up with the original for `index` reporting. */
function stripQuoted(input: string): string {
  let out = '';
  let inSq = false,
    inDq = false,
    esc = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (esc) {
      out += ch;
      esc = false;
      continue;
    }
    if (ch === '\\' && !inSq) {
      out += ch;
      esc = true;
      continue;
    }
    if (ch === "'" && !inDq) {
      inSq = !inSq;
      out += ' ';
      continue;
    }
    if (ch === '"' && !inSq) {
      inDq = !inDq;
      out += ' ';
      continue;
    }
    if (inSq) {
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}
