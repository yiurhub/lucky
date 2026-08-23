import { checkBashInjection, isZshDangerousCommand } from "../bash/security.mjs";
import { startsWithBareShellPrefix, stripSafeWrappers } from "../bash/wrappers.mjs";
import { isReadOnlyBash, splitCompound } from "./readonly-bash.mjs";
import { loadPermissions, writePermissions } from "./store.mjs";
//#region src/utils/permissions/match.ts
/** Approval-gate decision + rule matching + accept-edits bash filter.
*  Single home for the match-side of the permission system; store.ts owns
*  the persistence layer. */
const LAYERS = [
	"policy",
	"user",
	"project",
	"local",
	"session"
];
/** CC PermissionRule matching: toolName must match exactly; a rule with no
*  ruleContent is a whole-tool rule (CC's bare `{toolName}`). For bash the
*  ruleContent is a command prefix — CC writes it as `prefix` or `prefix:*`,
*  so strip the `:*` suffix and prefix-match the command. For other tools a
*  ruleContent (hand-added, e.g. a path prefix) matches any string arg that
*  equals or starts with it. */
function ruleMatches(rule, toolName, args) {
	if (rule.toolName !== toolName) return false;
	if (!rule.ruleContent) return true;
	if (toolName === "bash") {
		const cmd = typeof args.command === "string" ? args.command.trimStart() : "";
		const prefix = rule.ruleContent.replace(/:\s*\*$/, "").trim();
		return prefix.length > 0 && cmd.startsWith(prefix);
	}
	return Object.values(args).some((v) => typeof v === "string" && (v === rule.ruleContent || v.startsWith(rule.ruleContent)));
}
function matchPermissionPattern(toolName, args) {
	const perm = loadPermissions();
	let allow = null;
	for (const layer of LAYERS) {
		const rules = perm[layer];
		if (!Array.isArray(rules)) continue;
		for (const rule of rules) {
			if (!rule || typeof rule.toolName !== "string" || !ruleMatches(rule, toolName, args)) continue;
			if (rule.behavior === "deny") return {
				layer,
				behavior: "deny",
				toolName: rule.toolName,
				ruleContent: rule.ruleContent
			};
			if (rule.behavior === "ask") return {
				layer,
				behavior: "ask",
				toolName: rule.toolName,
				ruleContent: rule.ruleContent
			};
			if (rule.behavior === "allow" && !allow) allow = {
				layer,
				behavior: "allow",
				toolName: rule.toolName,
				ruleContent: rule.ruleContent
			};
		}
	}
	return allow;
}
/** CC getCommandPrefixStatic approximation: the stable head of a bash command —
*  output redirections stripped, then everything from the first shell operator
*  or flag onward dropped. `touch /tmp/x` stays exact (no flag), but
*  `git diff --stat` → `git diff`. Used as ruleContent for accept-session so the
*  next similar command auto-allows, without the over-broad bare `git`. */
function extractBashPrefix(command) {
	let c = command.trim();
	c = c.split(/\s*(?:\|\||&&|;|\|)\s*/)[0].trim();
	c = c.replace(/\s*(?:>>?|2>&1|1>&2)(?:\s+\S+)?/g, "").trim();
	const flag = c.search(/\s+-/);
	if (flag > 0) c = c.slice(0, flag).trim();
	return c;
}
/** CC writes "don't ask again" rules to localSettings by default; lucky stores
*  all layers in ~/.lucky/permissions.json, so a CC destination maps to a layer.
*  `policy` has no CC equivalent (lucky's extra org-override top layer). */
const DEST_TO_LAYER = {
	userSettings: "user",
	projectSettings: "project",
	localSettings: "local",
	session: "session"
};
/** CC persistPermissionUpdates parity: apply addRules/removeRules to the
*  destination-mapped config layer. One load→write. Dedupes addRules by
*  (toolName, ruleContent, behavior) so re-approving the same call is a no-op. */
function applyPermissionUpdates(updates) {
	if (!updates.length) return;
	const next = { ...loadPermissions() };
	for (const u of updates) {
		const layer = DEST_TO_LAYER[u.destination];
		const arr = next[layer] = [...next[layer]];
		if (u.type === "addRules") for (const r of u.rules) {
			const rc = r.ruleContent ?? "";
			if (!arr.some((x) => x.toolName === r.toolName && (x.ruleContent ?? "") === rc && x.behavior === u.behavior)) arr.push({
				toolName: r.toolName,
				...rc ? { ruleContent: rc } : {},
				behavior: u.behavior,
				createdAt: Date.now()
			});
		}
		else next[layer] = arr.filter((x) => !u.rules.some((r) => r.toolName === x.toolName && (r.ruleContent ?? "") === (x.ruleContent ?? "")));
	}
	writePermissions(next);
}
const ACCEPT_EDITS_BASH_ALLOWLIST = /* @__PURE__ */ new Set([
	"mkdir",
	"touch",
	"rm",
	"rmdir",
	"mv",
	"cp",
	"sed"
]);
/** CC cd+write compound guard: a compound command that runs `cd` AND then a
*  write/mutation against a different directory is treated as a cross-dir
*  write — block it from auto-allow so the user can confirm. Verbatim from
*  CC readOnlyValidation.ts:1917-1923 + pathValidation cd-write detection.
*  lucky's existing partHasMutator catches redirects/substitution, but not
*  the compound `cd X && rm -rf Y` shape — this is the targeted gap. */
function isCdWriteCompound(command) {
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
			const base = trimmed.split(/\s+/)[0] ?? "";
			if ([
				"rm",
				"rmdir",
				"mv",
				"cp",
				"sed",
				"touch",
				"mkdir",
				"chmod",
				"chown"
			].includes(base)) return true;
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
function evaluateToolApproval(toolName, args) {
	const m = matchPermissionPattern(toolName, args);
	if (m?.behavior === "deny") return {
		verdict: "deny",
		layer: m.layer,
		reason: `Blocked by ${m.layer} permission rule`
	};
	if (m?.behavior === "ask") return {
		verdict: "prompt",
		layer: m.layer,
		reason: `Forced prompt by ${m.layer} permission rule`
	};
	if (toolName === "bash" && typeof args.command === "string") {
		const command = args.command;
		const injection = checkBashInjection(command);
		if (injection) return {
			verdict: "deny",
			reason: `Bash injection blocked (${injection.message})`
		};
		const stripped = stripSafeWrappers(command);
		const firstBase = stripped.split(/[\s;&|]+/)[0] ?? "";
		if (isZshDangerousCommand(firstBase)) return {
			verdict: "deny",
			reason: `Zsh module/builtin blocked: ${firstBase}`
		};
		if (startsWithBareShellPrefix(stripped)) {}
		if (isCdWriteCompound(command)) return {
			verdict: "prompt",
			reason: "Compound cd + write requires approval (cross-directory mutation)"
		};
		if (isReadOnlyBash(stripped)) return {
			verdict: "allow",
			reason: "Read-only command"
		};
	}
	if (m?.behavior === "allow") return {
		verdict: "allow",
		layer: m.layer,
		reason: `Allowed by ${m.layer} permission rule`
	};
	return {
		verdict: "prompt",
		reason: `${toolName} requires approval`
	};
}
/** Compute a per-bash-call verdict adjustment for accept-edits mode. CC
*  only auto-allows a tight set of file-system commands in this mode; the
*  approval gate itself is already aware of accept-edits for the file-write
*  tools via ToolMeta.mutates (see nodes.ts approveTool). This helper is
*  the bash-side equivalent: returns "allow" for ACCEPT_EDITS_BASH_ALLOWLIST
*  base commands, "prompt" for everything else (so the user can still deny).
*  Called from nodes.ts when mode === "accept-edits" and the bash approval
*  gate has already returned prompt. */
function getAcceptEditsBashVerdict(command) {
	const stripped = stripSafeWrappers(command);
	const base = stripped.split(/[\s;&|]+/)[0] ?? stripped.split(/\s+/)[0] ?? "";
	return ACCEPT_EDITS_BASH_ALLOWLIST.has(base) ? "allow" : "prompt";
}
//#endregion
export { applyPermissionUpdates, evaluateToolApproval, extractBashPrefix, getAcceptEditsBashVerdict, matchPermissionPattern };
