/** Approval-gate decision + rule matching + accept-edits bash filter.
 *  Single home for the match-side of the permission system; store.ts owns
 *  the persistence layer. */
import type {
  ApprovalVerdict,
  PermMatch,
  PermissionLayers,
  PermissionRule,
  PermissionUpdate,
  PermissionUpdateDestination,
} from './types.js';
import { loadPermissions, writePermissions } from './store.js';
import { isReadOnlyBash, splitCompound } from './readonly-bash.js';
import { stripSafeWrappers, startsWithBareShellPrefix } from '@/utils/bash/wrappers.js';
import { checkBashInjection, isZshDangerousCommand } from '@/utils/bash/security.js';

// ── 5-layer rule matching (deny wins globally) ───────────────────────────
// Precedence high→low: policy > user > project > local > session. A deny in
// ANY layer wins (CC merges sources, deny>allow>prompt); otherwise the first
// allow match is used. Order matches the schema comment in config/schemas.ts.
const LAYERS = ['policy', 'user', 'project', 'local', 'session'] as const;

/** CC PermissionRule matching: toolName must match exactly; a rule with no
 *  ruleContent is a whole-tool rule (CC's bare `{toolName}`). For bash the
 *  ruleContent is a command prefix — CC writes it as `prefix` or `prefix:*`,
 *  so strip the `:*` suffix and prefix-match the command. For other tools a
 *  ruleContent (hand-added, e.g. a path prefix) matches any string arg that
 *  equals or starts with it. */
function ruleMatches(rule: PermissionRule, toolName: string, args: Record<string, unknown>): boolean {
  if (rule.toolName !== toolName) return false;
  if (!rule.ruleContent) return true;
  if (toolName === 'bash') {
    const cmd = typeof args.command === 'string' ? args.command.trimStart() : '';
    const prefix = rule.ruleContent.replace(/:\s*\*$/, '').trim();
    return prefix.length > 0 && cmd.startsWith(prefix);
  }
  return Object.values(args).some(
    (v) => typeof v === 'string' && (v === rule.ruleContent || v.startsWith(rule.ruleContent!))
  );
}

export function matchPermissionPattern(toolName: string, args: Record<string, unknown>): PermMatch | null {
  const perm = loadPermissions();
  let allow: PermMatch | null = null;
  for (const layer of LAYERS) {
    const rules = perm[layer];
    if (!Array.isArray(rules)) continue;
    for (const rule of rules) {
      if (!rule || typeof rule.toolName !== 'string' || !ruleMatches(rule, toolName, args)) continue;
      // Deny wins globally; ask wins over allow and read-only auto-allow
      // (CC semantics: an explicit ask rule forces a prompt even when an
      // allow rule or a read-only heuristic would otherwise let it through).
      if (rule.behavior === 'deny') {
        return { layer, behavior: 'deny', toolName: rule.toolName, ruleContent: rule.ruleContent };
      }
      if (rule.behavior === 'ask') {
        return { layer, behavior: 'ask', toolName: rule.toolName, ruleContent: rule.ruleContent };
      }
      if (rule.behavior === 'allow' && !allow) {
        allow = { layer, behavior: 'allow', toolName: rule.toolName, ruleContent: rule.ruleContent };
      }
    }
  }
  return allow;
}

/** CC getCommandPrefixStatic approximation: the stable head of a bash command —
 *  output redirections stripped, then everything from the first shell operator
 *  or flag onward dropped. `touch /tmp/x` stays exact (no flag), but
 *  `git diff --stat` → `git diff`. Used as ruleContent for accept-session so the
 *  next similar command auto-allows, without the over-broad bare `git`. */
export function extractBashPrefix(command: string): string {
  let c = command.trim();
  // Split the compound command first (CC extracts per-segment prefixes), so an
  // operator like `|` sitting after a redirect isn't swallowed by the redirect's
  // target token. Redirects are separate AST nodes in CC and never reach the
  // prefix — strip them here (target optional: `> file` and bare `2>&1` both drop).
  c = c.split(/\s*(?:\|\||&&|;|\|)\s*/)[0].trim();
  c = c.replace(/\s*(?:>>?|2>&1|1>&2)(?:\s+\S+)?/g, '').trim();
  const flag = c.search(/\s+-/);
  if (flag > 0) c = c.slice(0, flag).trim();
  return c;
}

/** CC writes "don't ask again" rules to localSettings by default; lucky stores
 *  all layers in ~/.lucky/permissions.json, so a CC destination maps to a layer.
 *  `policy` has no CC equivalent (lucky's extra org-override top layer). */
const DEST_TO_LAYER: Record<PermissionUpdateDestination, 'user' | 'project' | 'local' | 'session'> = {
  userSettings: 'user',
  projectSettings: 'project',
  localSettings: 'local',
  session: 'session',
};

/** CC "don't ask again" parity: persist an approved call as an allow rule at
 *  the verdict's destination layer (localSettings by default — CC never writes
 *  the hand-edited project/user layers). Bash stores the command prefix so the
 *  next similar command auto-allows; every other tool stores a whole-tool
 *  rule. A bash command with no extractable prefix writes nothing — a bare
 *  `bash` allow rule would auto-allow every command. */
export function rememberApproval(
  toolName: string,
  args: Record<string, unknown>,
  destination: PermissionUpdateDestination = 'localSettings'
): void {
  if (toolName === 'bash') {
    const prefix = typeof args.command === 'string' ? extractBashPrefix(args.command) : '';
    if (!prefix) return;
    return applyPermissionUpdates([
      { type: 'addRules', destination, behavior: 'allow', rules: [{ toolName, ruleContent: prefix }] },
    ]);
  }
  applyPermissionUpdates([{ type: 'addRules', destination, behavior: 'allow', rules: [{ toolName }] }]);
}

/** CC persistPermissionUpdates parity: apply addRules/removeRules to the
 *  destination-mapped config layer. One load→write. Dedupes addRules by
 *  (toolName, ruleContent, behavior) so re-approving the same call is a no-op. */
export function applyPermissionUpdates(updates: PermissionUpdate[]): void {
  if (!updates.length) return;
  const next: PermissionLayers = { ...loadPermissions() };
  for (const u of updates) {
    const layer = DEST_TO_LAYER[u.destination];
    const arr = (next[layer] = [...next[layer]]);
    if (u.type === 'addRules') {
      for (const r of u.rules) {
        const rc = r.ruleContent ?? '';
        const exists = arr.some(
          (x) => x.toolName === r.toolName && (x.ruleContent ?? '') === rc && x.behavior === u.behavior
        );
        if (!exists) {
          arr.push({
            toolName: r.toolName,
            ...(rc ? { ruleContent: rc } : {}),
            behavior: u.behavior,
            createdAt: Date.now(),
          });
        }
      }
    } else {
      next[layer] = arr.filter(
        (x) => !u.rules.some((r) => r.toolName === x.toolName && (r.ruleContent ?? '') === (x.ruleContent ?? ''))
      );
    }
  }
  writePermissions(next);
}

// ── ACCEPT-EDITS bash filter (CC modeValidation.ts:7 ACCEPT_EDITS_ALLOWED_COMMANDS) ──
// In accept-edits mode the user has pre-approved the file-write tools (Write /
// Edit / edit_persona) AND a tight set of bash commands that are normally
// mutating but considered safe alongside edits: mkdir / touch / rm / rmdir /
// mv / cp / sed. Without this gate, accept-edits auto-allows ALL bash, which
// is too broad — `rm -rf ~` would slip through.
const ACCEPT_EDITS_BASH_ALLOWLIST: ReadonlySet<string> = new Set(['mkdir', 'touch', 'rm', 'rmdir', 'mv', 'cp', 'sed']);

/** CC cd+write compound guard: a compound command that runs `cd` AND then a
 *  write/mutation against a different directory is treated as a cross-dir
 *  write — block it from auto-allow so the user can confirm. Verbatim from
 *  CC readOnlyValidation.ts:1917-1923 + pathValidation cd-write detection.
 *  lucky's existing partHasMutator catches redirects/substitution, but not
 *  the compound `cd X && rm -rf Y` shape — this is the targeted gap. */
function isCdWriteCompound(command: string): boolean {
  const parts = splitCompound(command);
  if (parts.length < 2) return false;
  let sawCd = false;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!sawCd && /^cd(?:\s|\s+['"][^'"]*['"]|\s+[^\s;|&`$(){}><#\\!]+|$)/.test(trimmed)) {
      sawCd = true;
      continue;
    }
    if (sawCd) {
      // After a cd, any of the write/file-modifying base commands triggers the guard.
      const base = trimmed.split(/\s+/)[0] ?? '';
      if (['rm', 'rmdir', 'mv', 'cp', 'sed', 'touch', 'mkdir', 'chmod', 'chown'].includes(base)) return true;
    }
  }
  return false;
}

/** The single approval-gate decision: deny-wins (checked first, so an
 *  explicit deny blocks even read-only commands); ask forces a prompt and
 *  pierces allow + read-only auto-allow; then read-only auto-allow; then
 *  allow rule; else prompt. For bash, deny-injection + zsh-dangerous + the
 *  cd+write compound guard run first as deny-fast-paths, then the stripped
 *  command flows through the read-only fast-path so `FOO=bar rm -rf /` (after
 *  wrapper stripping of FOO=bar) doesn't slip past via the deny layer's
 *  prefix mismatch. */
export function evaluateToolApproval(
  toolName: string,
  args: Record<string, unknown>
): { verdict: ApprovalVerdict; layer?: string; reason: string } {
  const m = matchPermissionPattern(toolName, args);
  if (m?.behavior === 'deny') {
    return { verdict: 'deny', layer: m.layer, reason: `Blocked by ${m.layer} permission rule` };
  }
  if (m?.behavior === 'ask') {
    return { verdict: 'prompt', layer: m.layer, reason: `Forced prompt by ${m.layer} permission rule` };
  }

  if (toolName === 'bash' && typeof args.command === 'string') {
    const command = args.command;
    // (1) Injection deny-fast-path: command/process substitution + zsh-only
    //     expansions + PowerShell syntax (bash injection validators).
    const injection = checkBashInjection(command);
    if (injection) return { verdict: 'deny', reason: `Bash injection blocked (${injection.message})` };
    // (2) Strip safe wrappers before further checks, so a wrapped read-only
    //     command auto-allows and a wrapped dangerous command denies via the
    //     inner base-command's verdict.
    const stripped = stripSafeWrappers(command);
    // (3) Zsh-dangerous base-command deny-fast-path.
    const firstBase = stripped.split(/[\s;&|]+/)[0] ?? '';
    if (isZshDangerousCommand(firstBase)) {
      return { verdict: 'deny', reason: `Zsh module/builtin blocked: ${firstBase}` };
    }
    // (4) Bare-shell-prefix guard: a wrapped command that starts with bash/zsh/etc.
    //     escapes our deny-layer prefix matching — fall through to prompt so the
    //     user sees and approves the actual payload.
    if (startsWithBareShellPrefix(stripped)) {
      // Read-only fast-path can still win for `bash -c "cat foo"` — pass through.
    }
    // (5) cd+write compound guard (CC pathValidation + readOnlyValidation).
    if (isCdWriteCompound(command)) {
      return { verdict: 'prompt', reason: 'Compound cd + write requires approval (cross-directory mutation)' };
    }
    // (6) Read-only auto-allow on the STRIPPED command so `FOO=bar ls` matches
    //     the same regex as bare `ls`.
    if (isReadOnlyBash(stripped)) return { verdict: 'allow', reason: 'Read-only command' };
  }

  if (m?.behavior === 'allow') {
    return { verdict: 'allow', layer: m.layer, reason: `Allowed by ${m.layer} permission rule` };
  }
  return { verdict: 'prompt', reason: `${toolName} requires approval` };
}

/** Compute a per-bash-call verdict adjustment for accept-edits mode. CC
 *  only auto-allows a tight set of file-system commands in this mode; the
 *  approval gate itself is already aware of accept-edits for the file-write
 *  tools via ToolMeta.mutates (see nodes.ts approveTool). This helper is
 *  the bash-side equivalent: returns "allow" for ACCEPT_EDITS_BASH_ALLOWLIST
 *  base commands, "prompt" for everything else (so the user can still deny).
 *  Called from nodes.ts when mode === "accept-edits" and the bash approval
 *  gate has already returned prompt. */
export function getAcceptEditsBashVerdict(command: string): ApprovalVerdict {
  const stripped = stripSafeWrappers(command);
  const base = stripped.split(/[\s;&|]+/)[0] ?? stripped.split(/\s+/)[0] ?? '';
  return ACCEPT_EDITS_BASH_ALLOWLIST.has(base) ? 'allow' : 'prompt';
}
