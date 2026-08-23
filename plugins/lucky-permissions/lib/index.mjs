import { getModeSnapshot } from "./dist/agents/core/mode-store.mjs";
import { toolMeta } from "./dist/agents/core/tool.mjs";
import "./dist/agents/core/tool-registry.mjs";
import z from "@deepseek-ai/schemastery";
//#region plugins/lucky-permissions/src/index.ts
/** Plugin name — must match the package name for dsh plugin loading. */
const name = "@lucky/dsh-permissions";
/** Dependencies injected by dsh before `apply` is called. */
const inject = ["approval"];
/** Plugin configuration schema (no options — the mode store drives behavior). */
const Config = z.object({});
/** Edit-class tool names without a lucky ToolMeta entry (the dsh-native
*  editors) — accept-edits auto-allows these alongside lucky tools that
*  declare `mutates: true`. */
const EDIT_CLASS = /* @__PURE__ */ new Set([
	"edit",
	"write",
	"str_replace_editor"
]);
/** Mode-driven pre-decision for one ask. `undefined` = no opinion — delegate
*  to the next answerer in the chain. */
function preDecide(toolName) {
	const meta = toolMeta[toolName];
	switch (getModeSnapshot()) {
		case "bypass-permissions": return "allowed-once";
		case "accept-edits": return meta?.mutates || EDIT_CLASS.has(toolName) ? "allowed-once" : void 0;
		case "plan": return meta?.readOnly ? void 0 : "rejected";
		default: return;
	}
}
/**
* Plugin apply function — called by dsh when the bundle loads. Registers the
* mode-aware answerer on the `approval/request` waterfall.
*/
function apply(ctx, _config) {
	ctx.effect(() => {
		return ctx.on("approval/request", async (req, next) => {
			return preDecide(req.toolName) ?? await next();
		});
	}, "lucky-permissions.apply()");
}
//#endregion
export { Config, apply, inject, name };
