/** Re-export center for the query module. External callers continue to
 *  import `@/agents/loop.js` (shim) and get the same surface. New code
 *  should import from a specific submodule (suspended / breaker / tools /
 *  payload / approvals / call-model / execute / compact / turn / pipe). */
export type { LoopContext, TurnOptions, ResumeValue, ParkSignal, Suspended } from './types.js';
export { hasSuspendedTurn, abortSuspendedTurn, park } from './suspended.js';
export { CircuitBreakerOpen } from './breaker.js';
export { buildToolSet } from './tools.js';
export { preparePayload, type PreparedPayload } from './payload.js';
export { buildPendingApprovals, partitionByMode, rejectionToolMessages, applyAcceptSession } from './approvals.js';
export {
  callModelStream,
  callModelInvoke,
  finalizeResponse,
  finalizeCallModel,
  callModelError,
  type CallModelResult,
} from './call-model.js';
export { executeTools } from './execute.js';
export {
  runCompaction,
  compactionThresholdTokens,
  detectToolLoop,
  toolFingerprint,
  type CompactionResult,
} from './compact.js';
export { runTurn, runTurnSync, reviewOutput } from './turn.js';
export { streamTurn, resumeTurn } from './pipe.js';
