import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "../commands-registry.js";

/** `/clear` — Claude Code parity. Empties the current thread in place
 *  (the empty state / Welcome re-renders), keeping the session id so history
 *  on disk and the mem0 agentId are preserved. Distinct from `/new`, which
 *  spins up a fresh session id. No confirmation, no output (CC behavior). */
export const call = async (_args: string, context: LocalJSXContext): Promise<LocalResult> => {
  context.onClearThread?.();
  return { type: "skip" };
};
