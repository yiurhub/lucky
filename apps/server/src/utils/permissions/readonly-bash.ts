/** Read-only bash detector (CC isReadOnlyBash parity). Single home for both the
 *  approval gate (utils/permissions/match.ts) and the bash tool, so the
 *  classifier never drifts. */

const SAFE_TAIL = '[^<>()$`|{}&;\\n\\r]';
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Commands whose flags cannot write files, execute code, or touch the
// network — safe to auto-run with arbitrary non-mutating args.
const SINGLE_CMDS = [
  'cat',
  'head',
  'tail',
  'wc',
  'stat',
  'strings',
  'hexdump',
  'od',
  'nl',
  'tac',
  'rev',
  'fold',
  'expand',
  'unexpand',
  'fmt',
  'cut',
  'paste',
  'column',
  'comm',
  'cmp',
  'diff',
  'readlink',
  'seq',
  'numfmt',
  'pr',
  'tsort',
  'grep',
  'egrep',
  'fgrep',
  'tr',
  'uniq',
  'cal',
  'uptime',
  'id',
  'uname',
  'df',
  'du',
  'free',
  'nproc',
  'locale',
  'groups',
  'getconf',
  'basename',
  'dirname',
  'realpath',
  'which',
  'type',
  'expr',
  'test',
  'true',
  'false',
  'sleep',
  'printf',
];
// Read-only git subcommands. Mutating ones (branch/tag/remote/stash/config/
// worktree) are deliberately excluded — they reach a mutation via common flags.
const GIT_RO_SUBCMDS = [
  'status',
  'diff',
  'log',
  'show',
  'blame',
  'ls-files',
  'ls-tree',
  'cat-file',
  'rev-parse',
  'describe',
  'shortlog',
  'annotate',
  'name-rev',
  'reflog',
  'rev-list',
  'merge-base',
  'for-each-ref',
  'symbolic-ref',
  'show-ref',
  'check-ignore',
  'check-attr',
];

const READONLY_REGEXES: RegExp[] = [
  ...SINGLE_CMDS.map((c) => new RegExp(`^${escapeRe(c)}(?:\\s|$)${SAFE_TAIL}*$`)),
  ...GIT_RO_SUBCMDS.map((s) => new RegExp(`^git ${s}(?:\\s|$)${SAFE_TAIL}*$`)),
  /^pwd$/,
  /^whoami$/,
  new RegExp(`^ls(?:\\s+${SAFE_TAIL}*)?$`),
  /^history(?:\s+\d+)?\s*$/,
  /^date(?:\s+\+${SAFE_TAIL}*)?$/,
  /^echo(?:\s+(?:'[^']*'|"[^"$<>\n\r]*"|[^|;&`$(){}><#\\!"'\s]+))*(?:\s+2>&1)?\s*$/,
];

/** Per-part mutator scan after compound splitting: redirect, background,
 *  backtick/`$(` substitution. Single quotes hide everything; double quotes
 *  still expand substitution, so backtick/`$(` count there too. */
function partHasMutator(input: string): boolean {
  let inSq = false,
    inDq = false,
    esc = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (esc) {
      esc = false;
      continue;
    }
    if (ch === '\\' && !inSq) {
      esc = true;
      continue;
    }
    if (ch === "'" && !inDq) {
      inSq = !inSq;
      continue;
    }
    if (ch === '"' && !inSq) {
      inDq = !inDq;
      continue;
    }
    if (inSq) continue;
    if (ch === '`') return true;
    if (ch === '$' && input[i + 1] === '(') return true;
    if (!inDq && (ch === '<' || ch === '>' || ch === '&')) return true;
  }
  return false;
}

/** Unquoted glob chars or `$var` expansion — the runtime value is unknowable,
 *  so the read-only regexes can't be trusted (CC containsUnquotedExpansion). */
function hasUnquotedExpansion(input: string): boolean {
  let inSq = false,
    inDq = false,
    esc = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (esc) {
      esc = false;
      continue;
    }
    if (ch === '\\' && !inSq) {
      esc = true;
      continue;
    }
    if (ch === "'" && !inDq) {
      inSq = !inSq;
      continue;
    }
    if (ch === '"' && !inSq) {
      inDq = !inDq;
      continue;
    }
    if (inSq) continue;
    if (ch === '$') {
      const n = input[i + 1];
      if (n && /[A-Za-z_@*#?!$0-9-]/.test(n)) return true;
    }
    if (inDq) continue;
    if (/[?*[\]]/.test(ch)) return true;
  }
  return false;
}

/** Quote-aware split on top-level `|`, `&&`, `||`, `;` so a read-only
 *  pipeline like `git log | head` auto-allows (every part must be read-only). */
function splitCompound(input: string): string[] {
  const parts: string[] = [];
  let cur = '',
    inSq = false,
    inDq = false,
    esc = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (esc) {
      cur += ch;
      esc = false;
      continue;
    }
    if (ch === '\\' && !inSq) {
      cur += ch;
      esc = true;
      continue;
    }
    if (ch === "'" && !inDq) {
      inSq = !inSq;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSq) {
      inDq = !inDq;
      cur += ch;
      continue;
    }
    if (!inSq && !inDq) {
      const two = ch + (input[i + 1] ?? '');
      if (two === '&&' || two === '||') {
        parts.push(cur);
        cur = '';
        i++;
        continue;
      }
      if (ch === '|' || ch === ';') {
        parts.push(cur);
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

function isReadOnlyPart(raw: string): boolean {
  let c = raw.trim();
  if (!c) return true;
  if (c.endsWith(' 2>&1')) c = c.slice(0, -5).trim();
  if (partHasMutator(c)) return false;
  // git config-injection + write-to-file guards (CC parity).
  if (/\bgit\b/.test(c) && /\s--?c[\s=]/.test(c)) return false;
  if (/\s--exec-path[\s=]/.test(c)) return false;
  if (/\s--config-env[\s=]/.test(c)) return false;
  if (/\s--output[=\s]/.test(c)) return false;
  return READONLY_REGEXES.some((r) => r.test(c));
}

export function isReadOnlyBash(command: string): boolean {
  const c = command.trim();
  if (!c) return false;
  if (hasUnquotedExpansion(c)) return false;
  return splitCompound(c).every(isReadOnlyPart);
}

// Exposed for the cd+write compound guard in match.ts (re-uses the same
// compound splitter so the guard and the read-only classifier see the
// same parts).
export { splitCompound };
