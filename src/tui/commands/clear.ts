import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "./registry.js";
import { clearPlanSlug } from "@/utils/plans.js";

/** `/clear` — Claude Code parity. Empties the current thread in place
 *  (the empty state / Welcome re-renders), keeping the session id so history
 *  on disk and the mem0 agentId are preserved. Distinct from `/new`, which
 *  spins up a fresh session id. No confirmation, no output (CC behavior).
 *  Clears the plan slug so the next plan lands in a fresh file (CC
 *  `clearPlanSlug` on /clear). */
export const call = async (_args: string, context: LocalJSXContext): Promise<LocalResult> => {
  context.onClearThread?.();
  clearPlanSlug(context.sessionId);
  return { type: "skip" };
};
