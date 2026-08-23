import { getEffortEnvOverride } from "./dist/agents/runtime/effort.mjs";
import { getSession } from "./dist/services/session/config.mjs";
import logger from "./dist/utils/logger.mjs";
import { ReasoningEffortId } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
//#region plugins/lucky-effort/src/index.ts
const log = logger("lucky-effort-plugin");
/** Plugin name — must match the package name for dsh plugin loading. */
const name = "@lucky/dsh-effort";
/** Dependencies injected by dsh before `apply` is called. */
const inject = ["llm"];
/** Plugin configuration schema (no options — the lucky session store drives it). */
const Config = z.object({});
/** Candidate ids per lucky level, most-preferred first — `max` clamps down
*  to `high` when the model has no `max` id (lucky's OpenAI mapping clamp). */
const CANDIDATES = {
	low: ["low"],
	medium: ["medium"],
	high: ["high"],
	max: ["max", "high"]
};
/** Explicit effort for a dsh agent's lucky session, if any. `undefined` when
*  the choice is not explicit (no lucky session / stored "auto" / no env) —
*  the dsh model default stays authoritative for foreign agents. */
async function explicitEffort(sid) {
	const env = getEffortEnvOverride();
	if (env !== void 0) return env ?? void 0;
	const stored = (await getSession(sid).catch(() => null))?.config?.effort;
	if (stored && stored !== "auto") return stored;
}
/** First candidate id the model accepts, validated via a standalone
*  prepareCall (no dispatch). `undefined` = keep the dsh default. */
async function supportedEffort(ctx, config, level) {
	for (const id of CANDIDATES[level]) try {
		const prepared = await ctx.llm.prepareCall({
			...config,
			reasoningEffort: ReasoningEffortId(id)
		});
		return prepared.config.reasoningEffort === void 0 ? id : prepared.config.reasoningEffort;
	} catch (e) {
		if (/UNSUPPORTED_REASONING_EFFORT/.test(String(e?.code ?? e?.message))) continue;
		log.warn({
			err: e?.message,
			id
		}, "effort validation failed — keeping dsh default");
		return;
	}
}
/**
* Plugin apply function — called by dsh when the bundle loads. Replaces the
* call config on the agent/request waterfall with lucky's explicit effort.
*/
function apply(ctx, _config) {
	ctx.effect(() => {
		return ctx.on("agent/request", async (payload, next) => {
			const config = await next();
			const level = await explicitEffort(payload.agent.id);
			if (!level) return config;
			const effort = await supportedEffort(ctx, config, level);
			return effort === void 0 ? config : {
				...config,
				reasoningEffort: ReasoningEffortId(effort)
			};
		});
	}, "lucky-effort.apply()");
}
//#endregion
export { Config, apply, inject, name };
