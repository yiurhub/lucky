import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "./registry.js";
import { compactSession, getAgentState } from "@/agents/index.js";
import { dispatch, EVENTS } from "@/services/bootstrap/events.js";
import { setPhase, setProgress, clearPhase } from "@/tui/stores/phase-store.js";

/** `/compact [focus]` — Claude Code parity. Forces context compaction now
 *  instead of waiting for the soft threshold; optional free-text is passed
 *  through as the summariser instruction (CC: `/compact focus on test output`).
 *  Drives the phase store for CC ProgressBar animation during the LLM call,
 *  then dispatches `compaction:done` so the renderer shows the banner. */
export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  setPhase("compacting");
  setProgress(0);
  try {
    const result = await compactSession(context.sessionId, args.trim() || undefined, (chunk) => {
      if (chunk.type === "progress") setProgress(chunk.ratio);
    });

    // Reload the compacted checkpoint into the TUI thread so messages reflect
    // the post-compaction state (CC parity: after /compact the thread shows
    // the summary banner + remaining context).
    try {
      const st = await getAgentState(context.sessionId);
      const rawMsgs = (st?.values as any)?.messages;
      if (Array.isArray(rawMsgs) && rawMsgs.length > 0 && context.runtimeRef?.current) {
        const { langChainToThreadLike } = await import("../adapters/langchain-bridge.js");
        const threadLike = langChainToThreadLike(rawMsgs);
        if (threadLike.length > 0) {
          context.runtimeRef.current.thread.reset?.(threadLike);
        }
      }
    } catch { /* best-effort reload */ }

    dispatch(EVENTS.COMPACTION_DONE, { sessionId: context.sessionId, manual: true, summary: result.text });
    return { type: "text", value: result.text };
  } finally {
    clearPhase();
  }
};
