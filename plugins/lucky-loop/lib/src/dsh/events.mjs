import logger, { init_logger } from "../utils/logger.mjs";
import { getDshSession } from "./loop.mjs";
import { createMessage } from "@deepseek-ai/dsh-llm";
//#region src/dsh/events.ts
init_logger();
const log = logger("dsh-events");
/** Live turn state per session id (one turn per session at a time — inflight gate). */
const turns = /* @__PURE__ */ new Map();
function append(session, type, data, surface) {
	try {
		if (surface) session.append(type, data, surface);
		else session.append(type, data);
	} catch (e) {
		log.warn({
			err: e?.message,
			type
		}, "dsh session append failed");
	}
}
/** content payload → plain string (the wire allows string | {content} objects). */
function textOf(data) {
	if (typeof data === "string") return data;
	return data?.content ?? "";
}
/** Open a turn (and its first step) in the dsh log. Called by the pipe before the first chunk. */
function dshTurnStart(sid, turnId) {
	const session = getDshSession(sid);
	if (!session) return;
	const turn = session.events.filter((e) => e.type === "turn/start").length + 1;
	turns.set(sid, {
		turn,
		step: 1,
		stepOpen: true,
		text: "",
		reasoning: "",
		toolArgs: /* @__PURE__ */ new Map(),
		sawTools: false
	});
	append(session, "turn/start", { turn });
	append(session, "step/start", {
		turn,
		step: 1
	});
}
/** Close the open step (if any). */
function closeStep(session, st) {
	if (!st.stepOpen) return;
	append(session, "step/end", {
		turn: st.turn,
		step: st.step
	});
	st.stepOpen = false;
}
/** Start the next step — used when assistant content resumes after tools (a new model call). */
function nextStep(session, st) {
	closeStep(session, st);
	st.step += 1;
	st.stepOpen = true;
	append(session, "step/start", {
		turn: st.turn,
		step: st.step
	});
}
/** Flush the accumulated assistant message for this turn (content blocks + usage). */
function flushAssistant(session, st, usage) {
	const blocks = [];
	if (st.reasoning) blocks.push({
		type: "reasoning",
		text: st.reasoning
	});
	if (st.text) blocks.push({
		type: "text",
		text: st.text
	});
	if (blocks.length === 0 && usage === void 0) return;
	const message = createMessage({
		role: "assistant",
		content: blocks,
		source: {
			kind: "model",
			provider: provenance.provider,
			model: provenance.model
		}
	});
	append(session, "assistant/message", {
		turn: st.turn,
		step: st.step,
		message,
		...usage ? { usage } : {}
	}, { surfaceOp: "append" });
	st.text = "";
	st.reasoning = "";
}
/** Close a turn in the dsh log. Called by the pipe on completion / park / abort. */
function dshTurnEnd(sid, reason) {
	const session = getDshSession(sid);
	const st = turns.get(sid);
	if (!session || !st) return;
	try {
		if (reason.kind === "error") flushAssistant(session, st);
		else flushAssistant(session, st);
		closeStep(session, st);
		append(session, "turn/end", {
			turn: st.turn,
			reason
		});
	} finally {
		turns.delete(sid);
	}
}
/** Record one user message entering a turn (appended by ensureLuckyAgent at runMessage). */
function dshUserMessage(sid, text) {
	const session = getDshSession(sid);
	if (!session) return;
	append(session, "user/message", createMessage({
		role: "user",
		content: [{
			type: "text",
			text
		}],
		source: { kind: "user" }
	}), { surfaceOp: "append" });
}
/** Project one wire frame into the dsh log. No-op when the session has no live dsh twin. */
function dshSinkChunk(sid, frame) {
	const session = getDshSession(sid);
	const st = turns.get(sid);
	if (!session || !st) return;
	try {
		switch (frame.type) {
			case "text":
			case "content": {
				const delta = textOf(frame.data);
				if (!delta) return;
				if (st.sawTools) {
					nextStep(session, st);
					st.sawTools = false;
				}
				st.text += delta;
				append(session, "assistant/chunk", {
					turn: st.turn,
					step: st.step,
					chunk: {
						type: "text-delta",
						index: 0,
						text: delta
					}
				});
				return;
			}
			case "thinking": {
				const d = frame.data;
				if (!d?.content) return;
				if (st.sawTools) {
					nextStep(session, st);
					st.sawTools = false;
				}
				st.reasoning += d.content;
				append(session, "assistant/chunk", {
					turn: st.turn,
					step: st.step,
					chunk: {
						type: "reasoning-delta",
						index: 0,
						text: d.content
					}
				});
				return;
			}
			case "tool_group": {
				const items = frame.data ?? [];
				for (const item of items) {
					if (!st.toolArgs.has(item.call_id) && item.status !== "Pending" && item.status !== "Confirming") {
						st.toolArgs.set(item.call_id, true);
						append(session, "tool/call", {
							turn: st.turn,
							step: st.step,
							callId: item.call_id,
							name: item.name,
							arguments: JSON.stringify({ description: item.description })
						});
					}
					if (item.status === "Success" || item.status === "Error" || item.status === "Canceled") {
						const text = typeof item.result_display === "string" ? item.result_display : item.result_display ? JSON.stringify(item.result_display) : "";
						const message = createMessage({
							role: "user",
							content: [{
								type: "tool-result",
								toolCallId: item.call_id,
								content: [{
									type: "text",
									text
								}]
							}],
							source: {
								kind: "tool",
								callId: item.call_id
							}
						});
						append(session, "tool/result", {
							turn: st.turn,
							step: st.step,
							message,
							...item.status === "Error" ? { error: {
								name: item.name,
								code: "TOOL_ERROR"
							} } : {}
						}, { surfaceOp: "append" });
						st.sawTools = true;
					}
				}
				return;
			}
			case "permission": {
				const d = frame.data;
				if (d?.call_id) st.toolArgs.set(d.call_id, d.args ?? true);
				return;
			}
			case "finish": {
				const u = frame.data;
				flushAssistant(session, st, u && (u.input_tokens ?? u.output_tokens) !== void 0 ? {
					inputTokens: u.input_tokens ?? 0,
					outputTokens: u.output_tokens ?? 0
				} : void 0);
				return;
			}
			default: return;
		}
	} catch (e) {
		log.warn({
			err: e?.message,
			type: frame.type
		}, "dsh sink chunk failed");
	}
}
let provenance = {
	provider: "lucky",
	model: "lucky-agent"
};
/** Wrap a non-piped generator (the headless runTurn path) with the same turn
*  lifecycle tap pipeTurn applies: turn boundaries + per-chunk projection. */
async function* tapDshTurn(gen, sid) {
	let started = false;
	try {
		while (true) {
			const { value, done } = await gen.next();
			if (done) return value;
			if (!started) {
				dshTurnStart(sid, String(value?.turn_id ?? ""));
				started = true;
			}
			if (value && typeof value === "object" && !value.__park) dshSinkChunk(sid, value);
			yield value;
		}
	} finally {
		if (started) dshTurnEnd(sid, { kind: "completed" });
	}
}
//#endregion
export { dshSinkChunk, dshTurnEnd, dshTurnStart, dshUserMessage, tapDshTurn };
