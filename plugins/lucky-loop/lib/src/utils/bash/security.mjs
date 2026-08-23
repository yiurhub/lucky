//#region src/utils/bash/security.ts
/** Ported verbatim from CC bashSecurity.ts:16-41 — covers process substitution,
*  $(…) command substitution, ${} / $[ ] parameter + arithmetic expansion,
*  zsh =cmd / [+] / {+} / always-blocks, PowerShell <# comments. Backtick
*  is matched separately via hasUnescapedBacktick (CC handles escaped
*  backticks as safe via hasUnescapedChar; for the deny-fast-path we want
*  strict and just block all backticks, escaping included). */
const COMMAND_SUBSTITUTION_PATTERNS = [
	{
		pattern: /<\(/,
		message: "process substitution <()"
	},
	{
		pattern: />\(/,
		message: "process substitution >()"
	},
	{
		pattern: /=\(/,
		message: "Zsh process substitution =()"
	},
	{
		pattern: /(?:^|[\s;&|])=[a-zA-Z_]/,
		message: "Zsh equals expansion (=cmd)"
	},
	{
		pattern: /\$\(/,
		message: "$() command substitution"
	},
	{
		pattern: /\$\{/,
		message: "${} parameter substitution"
	},
	{
		pattern: /\$\[/,
		message: "$[] legacy arithmetic expansion"
	},
	{
		pattern: /~\[/,
		message: "Zsh-style parameter expansion"
	},
	{
		pattern: /\(e:/,
		message: "Zsh-style glob qualifiers"
	},
	{
		pattern: /\(\+/,
		message: "Zsh glob qualifier with command execution"
	},
	{
		pattern: /\}\s*always\s*\{/,
		message: "Zsh always block (try/always construct)"
	},
	{
		pattern: /<#/,
		message: "PowerShell comment syntax"
	}
];
/** Backtick command substitution — separated from the main pattern list so
*  callers can show a clearer message. CC treats this as 'ask' (not deny);
*  we follow the same severity for parity. */
const BACKTICK_PATTERN = /`/;
/** Ported verbatim from CC bashSecurity.ts:45-74 — zsh module/builtin gate. */
const ZSH_DANGEROUS_COMMANDS = /* @__PURE__ */ new Set([
	"zmodload",
	"emulate",
	"sysopen",
	"sysread",
	"syswrite",
	"sysseek",
	"zpty",
	"ztcp",
	"zsocket",
	"mapfile",
	"zf_rm",
	"zf_mv",
	"zf_ln",
	"zf_chmod",
	"zf_chown",
	"zf_mkdir",
	"zf_rmdir",
	"zf_chgrp"
]);
/** Scan the unquoted region of a command for any forbidden injection pattern.
*  Returns the first hit (deterministic — array order matches CC) or null.
*  CC treats backticks as ask (not deny) and escapes as safe; we follow the
*  same ask severity by returning a hit with severity "ask", but the caller
*  still gets to decide — evaluateToolApproval maps it to deny-fast-path
*  because we have no separate ask layer at this stage. */
function checkBashInjection(command) {
	const unquoted = stripQuoted(command);
	for (const { pattern, message } of COMMAND_SUBSTITUTION_PATTERNS) {
		const m = unquoted.match(pattern);
		if (m && typeof m.index === "number") return {
			pattern: pattern.source,
			message,
			index: m.index
		};
	}
	const bt = unquoted.match(BACKTICK_PATTERN);
	if (bt && typeof bt.index === "number") return {
		pattern: "`",
		message: "backtick command substitution",
		index: bt.index
	};
	return null;
}
/** Returns true iff the command's first non-env-prefix token (i.e. the base
*  command the shell will dispatch) is in the zsh-dangerous list. Called
*  per compound segment after splitCompound. */
function isZshDangerousCommand(baseCommand) {
	return ZSH_DANGEROUS_COMMANDS.has(baseCommand);
}
/** Strip single + double quoted regions while preserving offsets. Tracks
*  quotes via the same shell-quote rules CC bashSecurity.ts uses (no escape
*  inside single quotes, `\\` elsewhere, double quotes don't nest). Returns
*  the input with quoted regions replaced by spaces so substring indices
*  line up with the original for `index` reporting. */
function stripQuoted(input) {
	let out = "";
	let inSq = false, inDq = false, esc = false;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (esc) {
			out += ch;
			esc = false;
			continue;
		}
		if (ch === "\\" && !inSq) {
			out += ch;
			esc = true;
			continue;
		}
		if (ch === "'" && !inDq) {
			inSq = !inSq;
			out += " ";
			continue;
		}
		if (ch === "\"" && !inSq) {
			inDq = !inDq;
			out += " ";
			continue;
		}
		if (inSq) {
			out += " ";
			continue;
		}
		out += ch;
	}
	return out;
}
//#endregion
export { COMMAND_SUBSTITUTION_PATTERNS, ZSH_DANGEROUS_COMMANDS, checkBashInjection, isZshDangerousCommand };
