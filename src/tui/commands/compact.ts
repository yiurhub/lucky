import type { BuiltinCommandModule, LocalResult, LocalJSXContext } from "./registry.js";
import { compactSession, getAgentState } from "@/agents/index.js";
import { setPhase, setProgress, clearPhase } from "@/tui/stores/phase-store.js";
import logger from "@/utils/logger.js";

const log = logger("compact-cmd");

/** `/compact [focus]` — Claude Code parity. Forces context compaction now
 *  instead of waiting for the soft threshold; optional free-text is passed
 *  through as the summariser instruction (CC: `/compact focus on test output`).
 *  Drives the phase store for CC ProgressBar animation during the LLM call.
 *
 *  Post-compact thread reload (CC `buildPostCompactMessages` parity): the
 *  whole thread is REPLACED by the post-compact transcript — summary banner +
 *  kept tail + the user's "/compact …" line — plus the "Compacted. N → M
 *  messages" display bubble. Returns `silent` so the adapter emits nothing of
 *  its own (a `text` result would ride the stream back and clobber the tail
 *  of the just-reset list). */
export const call = async (args: string, context: LocalJSXContext): Promise<LocalResult> => {
  setPhase("compacting");
  setProgress(0);
  log.info({ sid: context.sessionId, hasRuntimeRef: !!context.runtimeRef?.current, hasThread: !!context.runtimeRef?.current?.thread }, "compact cmd start");
  try {
    const focus = args.trim();
    const slashText = focus ? `/compact ${focus}` : "/compact";
    const result = await compactSession(context.sessionId, focus || undefined, (chunk) => {
      if (chunk.type === "progress") setProgress(chunk.ratio);
    }, slashText);
    log.info({ sid: context.sessionId, result: result.text }, "compactSession returned");

    // Replace the thread with the post-compact checkpoint transcript (the
    // slash line is persisted inside it, CC messagesToKeep parity), then the
    // display bubble on top — CC `buildDisplayText` parity ("Compacted" +
    // the ctrl+o expand hint, no N→M counts).
    try {
      const st = await getAgentState(context.sessionId);
      const rawMsgs = (st?.values as any)?.messages;
      log.info({ sid: context.sessionId, stateFound: !!st, rawMsgs: Array.isArray(rawMsgs) ? rawMsgs.length : typeof rawMsgs }, "getAgentState");
      if (Array.isArray(rawMsgs) && rawMsgs.length > 0 && context.runtimeRef?.current) {
        const { langChainToThreadLike } = await import("../adapters/langchain-bridge.js");
        const threadLike = langChainToThreadLike(rawMsgs);
        log.info({ sid: context.sessionId, rows: threadLike.length }, "bridge rows");
        if (threadLike.length > 0) {
          context.runtimeRef.current.thread.reset?.([
            ...threadLike,
            { role: "assistant", content: [{ type: "text", text: "Compacted (ctrl+o to see full summary)" }] },
          ]);
          log.info({ sid: context.sessionId, rows: threadLike.length + 1 }, "thread.reset called");
        }
      }
    } catch (e: any) {
      log.warn({ sid: context.sessionId, err: e?.message ?? String(e) }, "reload failed");
    }

    return { type: "silent" };
  } finally {
    clearPhase();
  }
};
