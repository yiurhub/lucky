/** Shared tool-permission evaluation for the approval gate (nodes.ts) and
 *  the /api/v1/permissions route: read-only bash auto-allow (Claude Code
 *  isReadOnly parity) + 5-layer rule matching where deny wins globally.
 *  Single home for both so the matcher never drifts between them. */
import { readFileSync, writeFileSync, existsSync, renameSync, statSync, watchFile } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";

/** CC-parity permission types (copied from Claude-Code/src/types/permissions.ts).
 *  The approval decision + stored rules use these exact shapes so the wire
 *  contract never drifts from CC's runtime `onAllow(input, updates, feedback)`. */
export type PermissionBehavior = "allow" | "deny" | "ask";
export type PermissionUpdateDestination = "userSettings" | "projectSettings" | "localSettings" | "session";
export interface PermissionRuleValue {
  toolName: string;
  ruleContent?: string;
}
export type PermissionOption = "accept-once" | "accept-session" | "reject";
export type PermissionUpdate =
  | { type: "addRules"; destination: PermissionUpdateDestination; rules: PermissionRuleValue[]; behavior: "allow" | "deny" }
  | { type: "removeRules"; destination: PermissionUpdateDestination; rules: PermissionRuleValue[] };

/** A stored rule in one config.json layer. CC's PermissionRule flattened with a
 *  createdAt stamp; 'ask' (force-prompt) is never stored — its absence IS the
 *  prompt default, so the persisted enum is allow|deny only. */
export interface PermissionRule extends PermissionRuleValue {
  behavior: "allow" | "deny";
  createdAt: number;
}

/** All five precedence layers loaded from ~/.lucky/permissions.json. */
export interface PermissionLayers {
  policy: PermissionRule[];
  user: PermissionRule[];
  project: PermissionRule[];
  local: PermissionRule[];
  session: PermissionRule[];
}

/** Match result surfaced to the /permissions match route + the approval gate. */
export interface PermMatch {
  layer: string;
  behavior: PermissionBehavior;
  toolName: string;
  ruleContent?: string;
}
export type ApprovalVerdict = "allow" | "deny" | "prompt";

// ── read-only bash (CC isReadOnly parity) ────────────────────────────────

// Chars disallowed after the command token: shell operators, redirects,
// command/process substitution, braces, variable sigils, newlines. A command
// whose tail contains any of these is not treated as read-only.
const SAFE_TAIL = "[^<>()$`|{}&;\\n\\r]";
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Commands whose flags cannot write files, execute code, or touch the
// network — safe to auto-run with arbitrary non-mutating args.
const SINGLE_CMDS = [
  "cat", "head", "tail", "wc", "stat", "strings", "hexdump", "od", "nl",
  "tac", "rev", "fold", "expand", "unexpand", "fmt", "cut", "paste", "column",
  "comm", "cmp", "diff", "readlink", "seq", "numfmt", "pr", "tsort",
  "grep", "egrep", "fgrep", "tr", "uniq",
  "cal", "uptime", "id", "uname", "df", "du", "free", "nproc", "locale",
  "groups", "getconf", "basename", "dirname", "realpath", "which", "type",
  "expr", "test", "true", "false", "sleep", "printf",
];
// Read-only git subcommands. Mutating ones (branch/tag/remote/stash/config/
// worktree) are deliberately excluded — they reach a mutation via common flags.
const GIT_RO_SUBCMDS = [
  "status", "diff", "log", "show", "blame", "ls-files", "ls-tree", "cat-file",
  "rev-parse", "describe", "shortlog", "annotate", "name-rev", "reflog",
  "rev-list", "merge-base", "for-each-ref", "symbolic-ref", "show-ref",
  "check-ignore", "check-attr",
];

const READONLY_REGEXES: RegExp[] = [
  ...SINGLE_CMDS.map((c) => new RegExp(`^${escapeRe(c)}(?:\\s|$)${SAFE_TAIL}*$`)),
  ...GIT_RO_SUBCMDS.map((s) => new RegExp(`^git ${s}(?:\\s|$)${SAFE_TAIL}*$`)),
  /^pwd$/,
  /^whoami$/,
  new RegExp(`^ls(?:\\s+${SAFE_TAIL}*)?$`),
  /^history(?:\s+\d+)?\s*$/,
  new RegExp(`^date(?:\\s+\\+${SAFE_TAIL}*)?$`),
  /^echo(?:\s+(?:'[^']*'|"[^"$<>\n\r]*"|[^|;&`$(){}><#\\!"'\s]+))*(?:\s+2>&1)?\s*$/,
];

/** Per-part mutator scan after compound splitting: redirect, background,
 *  backtick/`$(` substitution. Single quotes hide everything; double quotes
 *  still expand substitution, so backtick/`$(` count there too. */
function partHasMutator(input: string): boolean {
  let inSq = false, inDq = false, esc = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\" && !inSq) { esc = true; continue; }
    if (ch === "'" && !inDq) { inSq = !inSq; continue; }
    if (ch === '"' && !inSq) { inDq = !inDq; continue; }
    if (inSq) continue;
    if (ch === "`") return true;
    if (ch === "$" && input[i + 1] === "(") return true;
    if (!inDq && (ch === "<" || ch === ">" || ch === "&")) return true;
  }
  return false;
}

/** Unquoted glob chars or `$var` expansion — the runtime value is unknowable,
 *  so the read-only regexes can't be trusted (CC containsUnquotedExpansion). */
function hasUnquotedExpansion(input: string): boolean {
  let inSq = false, inDq = false, esc = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\" && !inSq) { esc = true; continue; }
    if (ch === "'" && !inDq) { inSq = !inSq; continue; }
    if (ch === '"' && !inSq) { inDq = !inDq; continue; }
    if (inSq) continue;
    if (ch === "$") {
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
  let cur = "", inSq = false, inDq = false, esc = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === "\\" && !inSq) { cur += ch; esc = true; continue; }
    if (ch === "'" && !inDq) { inSq = !inSq; cur += ch; continue; }
    if (ch === '"' && !inSq) { inDq = !inDq; cur += ch; continue; }
    if (!inSq && !inDq) {
      const two = ch + (input[i + 1] ?? "");
      if (two === "&&" || two === "||") { parts.push(cur); cur = ""; i++; continue; }
      if (ch === "|" || ch === ";") { parts.push(cur); cur = ""; continue; }
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

function isReadOnlyPart(raw: string): boolean {
  let c = raw.trim();
  if (!c) return true;
  if (c.endsWith(" 2>&1")) c = c.slice(0, -5).trim();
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

// ── 5-layer rule matching (deny wins globally) ───────────────────────────
// Precedence high→low: policy > user > project > local > session. A deny in
// ANY layer wins (CC merges sources, deny>allow>prompt); otherwise the first
// allow match is used. Order matches the schema comment in config/schemas.ts.
const LAYERS = ["policy", "user", "project", "local", "session"] as const;

// ── permission store (~/.lucky/permissions.json) ─────────────────────────
// Rules + the persisted runtime mode live in their own file, NOT config.json,
// so runtime-added "don't ask again" rules and mode flips never pollute the
// user's hand-edited config (CC keeps them in settings.local.json for the same
// reason). Sync mtime-cached singleton + atomic write + watchFile hot-reload —
// mirrors config/index.ts so the sync approval gate reads in-memory without
// per-call file I/O.
const PERMISSIONS_PATH = join(getLuckyDir(), "permissions.json");
const PERMISSIONS_BAK = PERMISSIONS_PATH + ".bak";

const EMPTY_LAYERS = (): PermissionLayers => ({ policy: [], user: [], project: [], local: [], session: [] });

/** CC PermissionMode (settings.permissions.defaultMode) — the process-wide
 *  approval switch persisted alongside the rules so a flip survives restart. */
export type PermissionMode = "default" | "plan" | "accept-edits" | "bypass-permissions";
const VALID_MODES: readonly PermissionMode[] = ["default", "plan", "accept-edits", "bypass-permissions"];

/** On-disk shape: the 5 rule layers + the persisted mode. */
interface PermissionFile {
  mode?: PermissionMode;
  policy?: unknown;
  user?: unknown;
  project?: unknown;
  local?: unknown;
  session?: unknown;
}

let layers: PermissionLayers = EMPTY_LAYERS();
let mode: PermissionMode = "default";
let permCachedMtime = 0;
let permWatcherStarted = false;

/** Coerce a parsed blob into a clean PermissionLayers, dropping malformed rules
 *  so a hand-edit typo can't crash the approval gate. */
function normalizeLayers(raw: PermissionFile | null | undefined): PermissionLayers {
  const pick = (k: "policy" | "user" | "project" | "local" | "session"): PermissionRule[] => {
    const arr = raw?.[k];
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (r): r is PermissionRule => !!r && typeof r.toolName === "string" && (r.behavior === "allow" || r.behavior === "deny"),
    );
  };
  return { policy: pick("policy"), user: pick("user"), project: pick("project"), local: pick("local"), session: pick("session") };
}

function startPermissionWatcher(): void {
  if (permWatcherStarted || !existsSync(PERMISSIONS_PATH)) return;
  permWatcherStarted = true;
  watchFile(PERMISSIONS_PATH, { interval: 2000 }, () => { try { reload(); } catch { /* keep last good */ } });
}

/** Sync reload with mtime cache — re-reads the file only when its mtime
 *  changes, then refreshes both the rule layers and the persisted mode. */
function reload(): void {
  if (!existsSync(PERMISSIONS_PATH)) {
    layers = EMPTY_LAYERS();
    mode = "default";
    permCachedMtime = 0;
    return;
  }
  const mtime = statSync(PERMISSIONS_PATH).mtimeMs;
  if (mtime === permCachedMtime) return;
  try {
    const raw = JSON.parse(readFileSync(PERMISSIONS_PATH, "utf-8")) as PermissionFile;
    layers = normalizeLayers(raw);
    mode = VALID_MODES.includes(raw.mode as PermissionMode) ? (raw.mode as PermissionMode) : "default";
    permCachedMtime = mtime;
  } catch {
    // keep the last good in-memory state on parse failure (config parity: never clobber)
  }
  startPermissionWatcher();
}

/** Sync load with mtime cache — returns the in-memory layers singleton
 *  (config.loadConfig parity). */
export function loadPermissions(): PermissionLayers {
  reload();
  return layers;
}

/** The persisted runtime mode (CC settings.permissions.defaultMode). */
export function loadPermissionMode(): PermissionMode {
  reload();
  return mode;
}

/** Atomic write (rename → .bak → write) preserving whichever of layers/mode
 *  the caller didn't touch, then update the in-memory cache + mtime. */
function writeRaw(nextLayers: PermissionLayers, nextMode: PermissionMode): void {
  if (existsSync(PERMISSIONS_PATH)) {
    try { renameSync(PERMISSIONS_PATH, PERMISSIONS_BAK); } catch { /* best-effort backup */ }
  }
  writeFileSync(PERMISSIONS_PATH, JSON.stringify({ mode: nextMode, ...nextLayers }, null, 2));
  layers = nextLayers;
  mode = nextMode;
  permCachedMtime = statSync(PERMISSIONS_PATH).mtimeMs;
  startPermissionWatcher();
}

/** Swap the rule layers, keeping the current mode. Mirrors config.writeConfig. */
export function writePermissions(perms: PermissionLayers): void {
  writeRaw(perms, mode);
}

/** CC PermissionUpdate setMode parity: persist the new mode, keeping the rules. */
export function writePermissionMode(next: PermissionMode): void {
  writeRaw(layers, next);
}

/** Boot init — ensure the permissions file exists (empty on first run), then
 *  prime the in-memory store + watcher. Called from bootstrap. */
export function initPermissionStore(): void {
  if (!existsSync(PERMISSIONS_PATH)) writePermissions(EMPTY_LAYERS());
  reload();
}

/** CC writes "don't ask again" rules to localSettings by default; lucky stores
 *  all layers in ~/.lucky/permissions.json, so a CC destination maps to a layer.
 *  `policy` has no CC equivalent (lucky's extra org-override top layer). */
const DEST_TO_LAYER: Record<PermissionUpdateDestination, "user" | "project" | "local" | "session"> = {
  userSettings: "user",
  projectSettings: "project",
  localSettings: "local",
  session: "session",
};

/** CC PermissionRule matching: toolName must match exactly; a rule with no
 *  ruleContent is a whole-tool rule (CC's bare `{toolName}`). For bash the
 *  ruleContent is a command prefix — CC writes it as `prefix` or `prefix:*`,
 *  so strip the `:*` suffix and prefix-match the command. For other tools a
 *  ruleContent (hand-added, e.g. a path prefix) matches any string arg that
 *  equals or starts with it. */
function ruleMatches(rule: PermissionRule, toolName: string, args: Record<string, unknown>): boolean {
  if (rule.toolName !== toolName) return false;
  if (!rule.ruleContent) return true;
  if (toolName === "bash") {
    const cmd = typeof args.command === "string" ? args.command.trimStart() : "";
    const prefix = rule.ruleContent.replace(/:\s*\*$/, "").trim();
    return prefix.length > 0 && cmd.startsWith(prefix);
  }
  return Object.values(args).some(
    (v) => typeof v === "string" && (v === rule.ruleContent || v.startsWith(rule.ruleContent!)),
  );
}

export function matchPermissionPattern(
  toolName: string,
  args: Record<string, unknown>,
): PermMatch | null {
  const perm = loadPermissions();
  let allow: PermMatch | null = null;
  for (const layer of LAYERS) {
    const rules = perm[layer];
    if (!Array.isArray(rules)) continue;
    for (const rule of rules) {
      if (!rule || typeof rule.toolName !== "string" || !ruleMatches(rule, toolName, args)) continue;
      if (rule.behavior === "deny") return { layer, behavior: "deny", toolName: rule.toolName, ruleContent: rule.ruleContent };
      if (rule.behavior === "allow" && !allow) allow = { layer, behavior: "allow", toolName: rule.toolName, ruleContent: rule.ruleContent };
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
  c = c.replace(/\s*(?:>>?|2>&1|1>&2)(?:\s+\S+)?/g, "").trim();
  const flag = c.search(/\s+-/);
  if (flag > 0) c = c.slice(0, flag).trim();
  return c;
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
    if (u.type === "addRules") {
      for (const r of u.rules) {
        const rc = r.ruleContent ?? "";
        const exists = arr.some(
          (x) => x.toolName === r.toolName && (x.ruleContent ?? "") === rc && x.behavior === u.behavior,
        );
        if (!exists) {
          arr.push({ toolName: r.toolName, ...(rc ? { ruleContent: rc } : {}), behavior: u.behavior, createdAt: Date.now() });
        }
      }
    } else {
      next[layer] = arr.filter(
        (x) => !u.rules.some((r) => r.toolName === x.toolName && (r.ruleContent ?? "") === (x.ruleContent ?? "")),
      );
    }
  }
  writePermissions(next);
}

/** The single approval-gate decision: deny-wins (checked first, so an
 *  explicit deny blocks even read-only commands), then read-only auto-allow,
 *  then allow rule, else prompt. */
export function evaluateToolApproval(
  toolName: string,
  args: Record<string, unknown>,
): { verdict: ApprovalVerdict; layer?: string; reason: string } {
  const m = matchPermissionPattern(toolName, args);
  if (m?.behavior === "deny") return { verdict: "deny", layer: m.layer, reason: `Blocked by ${m.layer} permission rule` };
  if (toolName === "bash" && typeof args.command === "string" && isReadOnlyBash(args.command)) {
    return { verdict: "allow", reason: "Read-only command" };
  }
  if (m?.behavior === "allow") return { verdict: "allow", layer: m.layer, reason: `Allowed by ${m.layer} permission rule` };
  return { verdict: "prompt", reason: `${toolName} requires approval` };
}
