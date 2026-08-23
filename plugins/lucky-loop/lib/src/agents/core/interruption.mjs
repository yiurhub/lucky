import { getMsgType } from "../graph/types.mjs";
//#region src/agents/core/interruption.ts
/** A persisted compaction-summary handoff (id/kind contract used by
*  `graph/compact.ts`) is bookkeeping, not a user prompt — it must not read
*  as an unanswered prompt. */
function isCompactionSummary(m) {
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
function detectTurnInterruption(messages) {
	if (!Array.isArray(messages) || messages.length === 0) return { kind: "none" };
	let last;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (getMsgType(messages[i]) === "system") continue;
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
const CONTINUATION_MESSAGE = "Continue from where you left off.";
//#endregion
export { CONTINUATION_MESSAGE, detectTurnInterruption };
