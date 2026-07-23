/** Backward-compat shim: canonical surface lives in `factory/` +
 *  `coordinator/`. External imports of `@/agents/index.js` continue to
 *  resolve to the same surface. New code should import from
 *  `@/agents/factory/index.js` or `@/agents/coordinator/index.js`. */
export {
  createLLM,
  buildSystemPrompt,
  initAgent,
  agentReady,
  isAgentInitialized,
  getChatAgent,
} from "@/agents/factory/index.js";
export {
  invoke,
  whenSessionIdle,
  isSessionRunning,
  withSessionWriteSlot,
  inflight,
  getAgentState,
  getAgentStateHistory,
  updateAgentState,
  applyMessagesReducer,
  compactSession,
  maybeGatewayCompress,
  runGatewayCompact,
  readArchiveMessages,
  type InvokeOptions,
  type ApprovalEntry,
  type StreamChunk,
} from "@/agents/coordinator/index.js";