/** Map the public `InvokeOptions` onto the loop's `TurnOptions`: frontend-
 *  passed tools become passthrough StructuredTools, and the rest thread
 *  straight through. Replaces the LangGraph `RunnableConfig` the graph used
 *  to carry these in `configurable`. */
import { wrapAsPassthrough } from '../core/tool-registry.js';
import type { TurnOptions } from '../query/index.js';
import type { InvokeOptions } from './types.js';

export function toTurnOptions(
  sessionId: string,
  unattended: boolean,
  options: InvokeOptions,
  streaming: boolean,
  modelId?: string
): TurnOptions {
  const extraTools = (options.tools ?? []).map(wrapAsPassthrough);
  return {
    sessionId,
    unattended,
    mode: options.mode,
    agentName: options.agentName,
    cwd: options.cwd,
    extraTools: extraTools.length ? extraTools : undefined,
    onChunk: options.onChunk,
    signal: options.signal,
    streaming,
    modelId,
    inlineParks: options.inlineParks,
    maxIterations: options.maxIterations,
  };
}
