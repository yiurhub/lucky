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

// Core surface — state, tools, registry, mode, message protocol.
export {
  DEFAULT_SESSION,
  type AgentStateType,
  type AgentPhase,
  type AgentMode,
  type GraphError,
  type ToolApproval,
} from "./core/state.js";
export {
  InteractiveType,
  ToolMeta,
  toolMeta,
  toolDisplayLabel,
  tools,
  initBuiltinTools,
  wrapAsPassthrough,
  registerProviderTools,
  registerPluginTools,
  syncExternalTools,
} from "./core/tool-registry.js";
export { setMode, getModeSnapshot, hydrateMode } from "./core/mode-store.js";
export { listAgents, getAgent, registerAgent, unregisterAgent, queueCommand, consumeCommand, wouldCreateCycle, type AgentRecord } from "./core/registry.js";
export { repairMessageSequence, filterValidMessages, sanitizeContentBlocks, ensureHumanTurn } from "./core/message-filter.js";
export { evaluateToolApproval } from "@/utils/permissions/index.js";