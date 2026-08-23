import { loadKnowledgeContext } from "./dist/services/memory/knowledge.mjs";
import logger from "./dist/utils/logger.mjs";
import z from "@deepseek-ai/schemastery";
//#region plugins/lucky-knowledge/src/index.ts
const log = logger("lucky-knowledge-plugin");
/** Plugin name — must match the package name for dsh plugin loading. */
const name = "@lucky/dsh-knowledge";
/** Dependencies injected by dsh before `apply` is called. */
const inject = ["systemPrompt"];
/** Plugin configuration schema (no options — the KB dir is lucky's own). */
const Config = z.object({});
/** Cache refresh cadence — picks up knowledge edits without a restart. */
const REFRESH_MS = 6e4;
/**
* Plugin apply function — called by dsh when the bundle loads. Registers the
* `lucky:knowledge` context section backed by the refreshed cache.
*/
function apply(ctx, _config) {
	ctx.effect(() => {
		let knowledgeText = "";
		const refresh = () => {
			loadKnowledgeContext().then((text) => {
				knowledgeText = text;
			}).catch((e) => log.warn({ err: e?.message }, "knowledge refresh failed"));
		};
		refresh();
		const timer = setInterval(refresh, REFRESH_MS);
		const dispose = ctx.systemPrompt.context({
			name: "lucky:knowledge",
			order: 118,
			text: () => knowledgeText
		});
		return () => {
			clearInterval(timer);
			dispose();
		};
	}, "lucky-knowledge.apply()");
}
//#endregion
export { Config, apply, inject, name };
