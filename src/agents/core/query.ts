/** Public query entry (CC `queryLoop` parity). New code should construct a
 *  `QueryEngine` via `createQueryEngine()` and call `.stream()` / `.resume()`
 *  / `.sync()` on it. The legacy `invoke(state, opts)` lives in
 *  `agents/index.js` and delegates to the default engine. */
import { QueryEngine, getDefaultEngine, type QueryEngineOptions } from '../coordinator/index.js';

export function createQueryEngine(opts?: QueryEngineOptions): QueryEngine {
  return opts ? new QueryEngine(opts) : getDefaultEngine();
}

export { QueryEngine, type QueryEngineOptions };
export { canUseTool, type CanUseToolCtx, type CanUseToolDecision } from '../coordinator/can-use-tool.js';
