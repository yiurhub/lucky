import { init_config, loadConfig } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import { getEffectiveModelConfig } from "../../services/providers/providers.mjs";
import { getTransportForModel } from "../transports/index.mjs";
import { createLLM } from "./llm.mjs";
import { initBuiltinTools } from "../core/tool-registry.mjs";
//#region src/agents/factory/init.ts
init_logger();
init_config();
const log = logger("agent");
let loopCtx = null;
let initialized = false;
let initPromise = null;
async function doInit() {
	if (initialized) return;
	await initBuiltinTools();
	const config = loadConfig();
	if (!getEffectiveModelConfig(config.defaults?.model?.primary || "")) {
		log.warn("No model config — agent not initialized");
		return;
	}
	const modelId = config.defaults?.model?.primary || "";
	const modelCfg = getEffectiveModelConfig(modelId)?.model;
	const ctxWindow = modelCfg?.contextWindow ?? 64e3;
	const maxOut = modelCfg?.maxTokens ?? 0;
	const transport = getTransportForModel(modelId);
	loopCtx = {
		llmStream: await createLLM(true),
		llmNostream: await createLLM(false),
		transport,
		contextWindow: ctxWindow,
		maxTokens: maxOut
	};
	initialized = true;
}
/** Awaitable gate: returns the init Promise (already in-flight or done).
*  Every entry point that needs `loopCtx` ready must `await agentReady()`
*  first. */
function agentReady() {
	return initPromise ??= doInit();
}
/** Live loop context (LLM clients + budget). Truthy once `doInit` succeeds —
*  used by the health route as an "agent reachable" signal without spinning
*  up a full turn. */
function getChatAgent() {
	return loopCtx;
}
//#endregion
export { agentReady, getChatAgent };
