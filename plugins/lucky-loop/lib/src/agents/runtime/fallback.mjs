import { init_config, loadConfig } from "../../config/index.mjs";
import { getEffectiveModelConfig } from "../../services/providers/providers.mjs";
import { getTransportForModel } from "../transports/index.mjs";
import { createLLM } from "../factory/llm.mjs";
//#region src/agents/runtime/fallback.ts
init_config();
const MAX_CHAIN = 3;
/** [primary, ...cfg.defaults.model.fallback], deduped, only ids that resolve
*  to a real provider config, capped at MAX_CHAIN. The session-model override
*  (`opts.modelId` — set by `engine.resolveLoopContext`) replaces the
*  primary; the global fallback list stays. */
function resolveFallbackChainIds(opts) {
	const cfg = loadConfig();
	const primary = opts.modelId || "";
	const chain = [];
	for (const id of [primary, ...cfg.defaults?.model?.fallback ?? []]) {
		if (!id || chain.includes(id)) continue;
		if (!getEffectiveModelConfig(id)) continue;
		chain.push(id);
		if (chain.length >= MAX_CHAIN) break;
	}
	return chain;
}
/** Build a full LoopContext for a model id — same construction as
*  `factory/init.ts` doInit, per-model (transport + window + clients). */
async function buildFallbackRuntime(modelId, opts) {
	const modelCfg = getEffectiveModelConfig(modelId)?.model;
	return {
		modelId,
		ctx: {
			llmStream: await createLLM(true, opts.sessionId, opts.signal, modelId),
			llmNostream: await createLLM(false, opts.sessionId, opts.signal, modelId),
			transport: getTransportForModel(modelId),
			contextWindow: modelCfg?.contextWindow ?? 64e3,
			maxTokens: modelCfg?.maxTokens ?? 0
		}
	};
}
//#endregion
export { buildFallbackRuntime, resolveFallbackChainIds };
