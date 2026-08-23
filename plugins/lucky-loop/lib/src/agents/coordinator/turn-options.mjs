import { wrapAsPassthrough } from "../core/tool-registry.mjs";
//#region src/agents/coordinator/turn-options.ts
/** Map the public `InvokeOptions` onto the loop's `TurnOptions`: frontend-
*  passed tools become passthrough StructuredTools, and the rest thread
*  straight through. Replaces the LangGraph `RunnableConfig` the graph used
*  to carry these in `configurable`. */
function toTurnOptions(sessionId, unattended, options, streaming, modelId) {
	const extraTools = (options.tools ?? []).map(wrapAsPassthrough);
	return {
		sessionId,
		unattended,
		mode: options.mode,
		agentName: options.agentName,
		cwd: options.cwd,
		extraTools: extraTools.length ? extraTools : void 0,
		onChunk: options.onChunk,
		signal: options.signal,
		streaming,
		modelId,
		inlineParks: options.inlineParks,
		maxIterations: options.maxIterations
	};
}
//#endregion
export { toTurnOptions };
