import logger, { init_logger } from "../../utils/logger.mjs";
import { registerSuspended, takeSuspended } from "./suspended.mjs";
import { runTurn } from "./turn.mjs";
import { cancelDshSubmissions, dshApprovalLoop, dshAskLoop, raceApproval, raceAsk } from "../../dsh/interaction.mjs";
import { dshSinkChunk, dshTurnEnd, dshTurnStart } from "../../dsh/events.mjs";
import { randomUUID } from "crypto";
//#region src/agents/query/pipe.ts
/** Stream pipe + resume (the lifecycle glue). */
init_logger();
logger("pipe");
/** How long an inline park waits for the user's verdict before the turn
*  aborts (headless run / UI closed). A park is either answered fast or is
*  never going to be — never pin the turn forever. */
const INLINE_PARK_TIMEOUT_MS = 3e5;
/** Surface a parked approval to the UI (TUI bus listener / live2d WS bridge)
*  so a turn with no active chat stream — subagent / cron / task / background
*  — still renders its approval prompt. In-process TUI subscribes to the bus;
*  the WS bridge forwards it to the frontend. */
function emitApprovalPending(sessionId, agentName, approvals) {
	import("../../services/bootstrap/events.mjs").then(({ bus, EVENTS }) => {
		bus.emit(EVENTS.APPROVAL_PENDING, {
			sessionId,
			agentName,
			approvals
		});
	});
}
/** Strip `ParkSignal` yields from the loop generator: on park, register the
*  suspended turn and emit the client-facing interrupt, then end this
*  response (the generator stays alive, suspended at its `await`, held in
*  `suspended`). Forwards every chunk through `onChunk` (subagent peer
*  forwarding) and tags with `agentName`.
*
*  `inlineParks` mode (subagent / cron / task / background) keeps the SAME
*  generator alive across an approval instead: it surfaces the approval via
*  `approval:pending`, registers the turn `inline: true`, and `await`s the
*  park's promise — the caller keeps iterating after the user decides, so
*  the turn resumes IN PLACE (CC sync-sub-agent approval bubbling) with no
*  separate resume stream and no double-iteration. */
function pipeTurn(gen, sid, opts) {
	const turnId = randomUUID();
	const turnMsgId = randomUUID();
	const startFrame = {
		type: "start",
		data: {},
		msg_id: turnMsgId,
		turn_id: turnId,
		conversation_id: sid
	};
	return (async function* () {
		yield startFrame;
		dshTurnStart(sid, turnId);
		while (true) {
			const { value, done } = await gen.next();
			if (done) {
				dshTurnEnd(sid, { kind: "completed" });
				return value;
			}
			if (value && value.__park) {
				const sig = value;
				if (opts.inlineParks) {
					emitApprovalPending(sid, opts.agentName, sig.approvals);
					registerSuspended(sid, {
						gen,
						resolve: sig.resolve,
						agentName: opts.agentName,
						inline: true
					});
					const timer = setTimeout(() => sig.resolve(void 0), INLINE_PARK_TIMEOUT_MS);
					try {
						if (sig.approvals.length === 1 && sig.approvals[0]?.toolName === "ask" && sig.approvals[0]?.args?.questions) {
							const questions = sig.approvals[0].args.questions;
							const { promise } = raceAsk(sid, questions, sig.promise);
							const result = await promise;
							if (result !== void 0) sig.resolve(result);
						} else if (sig.approvals.length > 0) {
							const { promise } = raceApproval(sid, sig.approvals[0], sig.promise);
							const result = await promise;
							if (result !== void 0) sig.resolve(result);
						} else await sig.promise;
					} finally {
						clearTimeout(timer);
					}
					continue;
				}
				registerSuspended(sid, {
					gen,
					resolve: sig.resolve,
					agentName: opts.agentName
				});
				const isAsk = sig.approvals.length === 1 && sig.approvals[0]?.toolName === "ask";
				if (isAsk && sig.approvals[0]?.args?.questions) dshAskLoop(sid, sig.approvals[0].args.questions);
				else if (sig.approvals.length > 0) dshApprovalLoop(sid, sig.approvals[0]);
				let parkFrame;
				if (isAsk) {
					const questions = sig.approvals[0]?.args?.questions ?? [];
					parkFrame = {
						type: "ask",
						data: {
							session_id: sid,
							request_id: sig.approvals[0]?.toolCallId ?? "",
							questions
						},
						msg_id: turnMsgId,
						turn_id: turnId,
						conversation_id: sid
					};
				} else {
					const firstApproval = sig.approvals[0];
					parkFrame = {
						type: "permission",
						data: {
							title: `${firstApproval?.toolName ?? "Tool"} wants to run`,
							action: firstApproval?.toolName ?? "",
							id: firstApproval?.toolCallId ?? "",
							call_id: firstApproval?.toolCallId ?? "",
							description: firstApproval?.reason ?? "",
							args: firstApproval?.args,
							options: [{
								label: "Allow",
								value: "allow"
							}, {
								label: "Deny",
								value: "deny"
							}]
						},
						msg_id: turnMsgId,
						turn_id: turnId,
						conversation_id: sid
					};
				}
				opts.onChunk?.(parkFrame);
				dshSinkChunk(sid, parkFrame);
				yield parkFrame;
				dshTurnEnd(sid, { kind: "blocked" });
				return;
			}
			const chunk = value;
			chunk.turn_id = turnId;
			opts.onChunk?.(chunk);
			dshSinkChunk(sid, chunk);
			yield chunk;
		}
	})();
}
/** Begin a streaming turn. Returns the client-facing generator; parks on the
*  first approval/ask. */
function streamTurn(ctx, state, opts) {
	return pipeTurn(runTurn(ctx, state, {
		...opts,
		streaming: true
	}), opts.sessionId, opts);
}
/** Resume a parked turn: resolve its deferred (the loop's `await` unblocks) and
*  return the *same* generator for continued iteration. Returns null when no
*  turn is parked on `sid` (e.g. a stale resume after restart). Returns the
*  literal `"inline"` when the park was handled by an inline driver (subagent /
*  cron / task / background) — that driver already owns the iteration, so the
*  caller must NOT consume a resumed generator (there is none); just treat the
*  verdict as delivered. */
function resumeTurn(sid, resume, opts = {}) {
	const s = takeSuspended(sid);
	if (!s) return null;
	s.resolve(resume);
	cancelDshSubmissions(sid);
	import("../../services/bootstrap/events.mjs").then(({ bus, EVENTS }) => {
		bus.emit(EVENTS.APPROVAL_SETTLED, { sessionId: sid });
	});
	if (s.inline) return "inline";
	return pipeTurn(s.gen, sid, {
		sessionId: sid,
		agentName: s.agentName,
		signal: opts.signal,
		onChunk: opts.onChunk
	});
}
//#endregion
export { emitApprovalPending, resumeTurn, streamTurn };
