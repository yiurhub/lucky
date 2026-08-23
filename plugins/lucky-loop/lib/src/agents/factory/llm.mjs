import { init_config, loadConfig } from "../../config/index.mjs";
import { getEffectiveModelConfig, getEffectiveProvider } from "../../services/providers/providers.mjs";
import { getSession } from "../../services/session/config.mjs";
import "../../services/session/sessions.mjs";
import { resolveModelId } from "../runtime/model-resolver.mjs";
import { effortToAnthropicBudget, effortToOpenAI, resolveAppliedEffort } from "../runtime/effort.mjs";
import { installUsageFetch } from "../query/raw-usage-capture.mjs";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
//#region src/agents/factory/llm.ts
/** LLM factory — builds the OpenAI/Anthropic client + binds the per-model
*  token budget + AbortSignal. Called once at init (`createLLM(true/false)`
*  for stream/no-stream variants) and again per-call inside the compaction
*  path (which uses its own client, bypassing the loop's chat client). */
init_config();
async function createLLM(streaming, sessionId, signal, overrideModelId) {
	const config = loadConfig();
	const modelId = overrideModelId || await resolveModelId(sessionId, config.defaults?.model?.primary || "", getSession);
	const modelInfo = getEffectiveModelConfig(modelId);
	const provider = getEffectiveProvider(modelInfo.provider);
	const baseConfig = {
		configuration: { baseURL: provider.baseUrl },
		timeout: 12e4
	};
	const maxTokens = streaming ? modelInfo.model.maxTokens : 21333;
	const effortOpts = {};
	if (modelInfo.model.effort !== false) {
		const session = sessionId ? await getSession(sessionId) : null;
		const level = resolveAppliedEffort(session?.config.effort);
		if (level && provider.api.startsWith("openai") && provider.api !== "ollama") effortOpts.reasoning_effort = effortToOpenAI(level);
		else if (level && provider.api === "anthropic-messages" && maxTokens && maxTokens > 2048) effortOpts.thinking = {
			type: "enabled",
			budget_tokens: Math.min(effortToAnthropicBudget(level), maxTokens - 1024)
		};
	}
	if (provider.api.startsWith("openai") || provider.api === "ollama") {
		const streamUsage = streaming && provider.api !== "ollama";
		return new ChatOpenAI({
			apiKey: provider.apiKey || "not-needed",
			model: modelInfo.model.id,
			maxTokens,
			...baseConfig,
			streaming,
			streamUsage,
			signal,
			...effortOpts
		});
	}
	return new ChatAnthropic({
		apiKey: provider.apiKey,
		model: modelInfo.model.id,
		maxTokens,
		clientOptions: {
			baseURL: provider.baseUrl,
			fetch: installUsageFetch()
		},
		streaming,
		signal,
		...baseConfig,
		...effortOpts
	});
}
//#endregion
export { createLLM };
