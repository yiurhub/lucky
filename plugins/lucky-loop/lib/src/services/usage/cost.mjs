import { getEffectiveModelConfig } from "../providers/providers.mjs";
//#region src/services/usage/cost.ts
/** Per-call cost from token counts — claude-code/hermes parity: each bucket
*  is priced at its own per-1M-token rate from the model's catalog cost.
*  Fresh input is the TOTAL input minus cacheRead+cacheWrite (LangChain
*  `usage_metadata.input_tokens` is TOTAL for both Anthropic and OpenAI).
*  Rates come from `Model.cost` (input / output / cache_read / cache_write);
*  0 for every bucket when the model has no pricing. All fields are TEXT
*  USD with 6 decimals (cc-switch stores money as strings). */
const fmt = (n) => n.toFixed(6);
function computeCallCost(modelId, fresh, output, cacheRead, cacheWrite) {
	const c = modelId ? getEffectiveModelConfig(modelId)?.model?.cost : void 0;
	const million = 1e6;
	const inputRate = c?.input ?? 0;
	const outputRate = c?.output ?? 0;
	const crRate = c?.cacheRead ?? c?.cache_read ?? 0;
	const cwRate = c?.cacheWrite ?? c?.cache_write ?? 0;
	const input = fresh * inputRate / million;
	const out = output * outputRate / million;
	const cr = cacheRead * crRate / million;
	const cw = cacheWrite * cwRate / million;
	return {
		inputCostUsd: fmt(input),
		outputCostUsd: fmt(out),
		cacheReadCostUsd: fmt(cr),
		cacheWriteCostUsd: fmt(cw),
		totalCostUsd: fmt(input + out + cr + cw)
	};
}
//#endregion
export { computeCallCost };
