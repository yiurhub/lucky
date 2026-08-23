import { evaluateToolApproval } from "./match.mjs";
//#region src/utils/permissions/use-can-use-tool.ts
const hooks = [];
/** Run every hook in order; return the first verdict that's not undefined.
*  Falling through all hooks returns the matcher verdict so the built-in
*  interactive approval flow still runs. */
async function resolveCanUseTool(toolName, args, ctx) {
	for (const hook of hooks) try {
		const v = await hook(toolName, args, ctx);
		if (v === "allow" || v === "deny" || v === "ask") return {
			behavior: v,
			via: "hook"
		};
	} catch {}
	const v = evaluateToolApproval(toolName, args);
	if (v.verdict === "allow") return {
		behavior: "allow",
		via: "matcher"
	};
	if (v.verdict === "deny") return {
		behavior: "deny",
		reason: v.reason,
		via: "matcher"
	};
	return {
		behavior: "ask",
		reason: v.reason,
		via: "matcher"
	};
}
//#endregion
export { resolveCanUseTool };
