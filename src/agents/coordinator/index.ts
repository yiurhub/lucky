/** Coordinator: public turn API + state inspection + compaction + inflight
 *  gate. Re-export center; the legacy `agents/index.ts` keeps re-exporting
 *  from here for back-compat. */
export { invoke, runMessage, runResume } from "./run.js";
export { QueryEngine, getDefaultEngine, ensureEngine, type QueryEngineOptions } from "./engine.js";
export { canUseTool, type CanUseToolCtx, type CanUseToolDecision } from "./can-use-tool.js";
export * as dispatch from "./dispatch/index.js";
export * as team from "./team/index.js";
export { whenSessionIdle, isSessionRunning, withSessionWriteSlot, inflight } from "./inflight.js";
export { getAgentState, getAgentStateHistory, updateAgentState } from "./state.js";
export { applyMessagesReducer } from "./reducer.js";
export { compactSession, maybeGatewayCompress, runGatewayCompact, readArchiveMessages } from "./compact.js";
export type { InvokeOptions, ApprovalEntry, StreamChunk } from "./types.js";