/** Re-export center for the graph module. External callers (loop.ts,
 *  index.ts, subgraphs) continue to import `@/agents/nodes.js` and get
 *  the same surface. New code should import the specific submodule
 *  (approval / sanitize / cache / trim / compact) directly. */
export { getMsgType, rebuildMessage, extractText } from "./types.js";
export { computeApprovalDiff } from "./approval.js";
export {
  ensureSystemFirst,
  sanitizeToolMessages,
  stripCompactionMarkers,
} from "./sanitize.js";
export {
  estimateTokens,
  applyCacheControl,
  stripOldImages,
  keepRecentByTokens,
} from "./cache.js";
export {
  trimToolOutputs,
  summarizeToolResult,
  truncateToolCallArgsJson,
  simpleHash,
  capByTokens,
} from "./trim.js";
export { compactMessages, SUMMARY_INPUT_FRACTION, buildStaticFallbackSummary } from "./compact.js";