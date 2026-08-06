/** Transcript-tail interruption inference — CC `conversationRecovery.ts:
 *  detectTurnInterruption` port onto the LangChain `BaseMessage` model.
 *
 *  Restart recovery used to key off the `inFlightTurn` / `resumePending`
 *  session.json markers (engine.ts hydrate). A hard kill or crash can take
 *  the process down before either marker is written, so the marker is a
 *  confirmation, not the primary signal: the persisted transcript tail alone
 *  tells us whether the last turn was interrupted. hydrate() runs this on the
 *  persisted messages BEFORE appending the new user prompt, so the
 *  just-submitted prompt never masks the interrupted tail. */
import type { BaseMessage } from "@langchain/core/messages";
import { getMsgType } from "../graph/types.js";

export type InterruptionKind =
  | { kind: "none" }
  | { kind: "interrupted_turn" }
  | { kind: "interrupted_prompt" };

/** A persisted compaction-summary handoff (id/kind contract used by
 *  `graph/compact.ts`) is bookkeeping, not a user prompt — it must not read
 *  as an unanswered prompt. */
function isCompactionSummary(m: any): boolean {
  return m?.id === "__compaction_summary__" || m?.additional_kwargs?.kind === "compaction_summary";
}

/** Infer whether the persisted tail of `messages` is an interrupted turn.
 *  CC rules (streaming `stop_reason` is null on persisted messages, so an
 *  assistant tail means the turn completed; only a non-assistant tail can be
 *  an interruption):
 *   - assistant tail            → none
 *   - orphan tool_result tail   → interrupted_turn
 *   - plain-text prompt tail    → interrupted_prompt
 *   - compaction-summary tail   → none (a handoff, not a pending prompt) */
export function detectTurnInterruption(messages: BaseMessage[]): InterruptionKind {
  if (!Array.isArray(messages) || messages.length === 0) return { kind: "none" };
  // Last turn-relevant message — skip system bookkeeping (CC skips
  // system/progress when locating the tail).
  let last: BaseMessage | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const t = getMsgType(messages[i]);
    if (t === "system") continue;
    last = messages[i];
    break;
  }
  if (!last) return { kind: "none" };
  const t = getMsgType(last);
  if (t === "ai") return { kind: "none" };
  if (t === "tool") return { kind: "interrupted_turn" };
  if (t === "human") {
    if (isCompactionSummary(last)) return { kind: "none" };
    return { kind: "interrupted_prompt" };
  }
  return { kind: "none" };
}

/** CC `conversationRecovery.ts:210-219` verbatim — an interrupted_turn is
 *  transformed into an interrupted_prompt by appending this synthetic user
 *  message, so the model resumes the pending work. (An existing
 *  interrupted_prompt needs no annotation: the unanswered prompt itself
 *  drives the model.) */
export const CONTINUATION_MESSAGE = "Continue from where you left off.";
