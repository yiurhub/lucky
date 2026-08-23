import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { toolMeta } from "../core/tool.mjs";
import { tools } from "../core/tool-registry.mjs";
import { join } from "path";
import { existsSync, readFileSync } from "fs";
//#region src/agents/query/tools.ts
/** Tool binding — resolve the bound StructuredTool[] for a turn:
*  builtins minus user-disabled names (`tools.json`), plus per-call
*  passthrough tools, filtered to read-only in plan mode — except `write`/
*  `edit`, which stay available so the model can author the plan file (the
*  path is gated to the plan dir inside each tool body; CC `isPlanMode`
*  parity). Re-read each turn so a settings toggle takes effect next turn. */
init_config();
function buildToolSet(opts) {
	let disabled = /* @__PURE__ */ new Set();
	try {
		const f = join(getLuckyDir(), "tools.json");
		if (existsSync(f)) {
			const parsed = JSON.parse(readFileSync(f, "utf-8"));
			disabled = new Set(Object.entries(parsed.enabled ?? {}).filter(([, on]) => on === false).map(([n]) => n));
		}
	} catch {}
	const filtered = tools.filter((t) => !disabled.has(t.name));
	const visible = opts.extraTools?.length ? [...filtered, ...opts.extraTools] : filtered;
	return opts.mode === "plan" ? visible.filter((t) => toolMeta[t.name]?.readOnly === true || t.name === "write" || t.name === "edit") : visible;
}
//#endregion
export { buildToolSet };
