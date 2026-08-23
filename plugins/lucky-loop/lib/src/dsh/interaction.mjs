import logger, { init_logger } from "../utils/logger.mjs";
import { getDshContext, isDshHostReady } from "./host.mjs";
import { getDshSession } from "./loop.mjs";
//#region src/dsh/interaction.ts
init_logger();
const log = logger("dsh-interaction");
/** Submit one tool approval into the dsh approval waterfall and wait for the
*  outcome. Resolves when any answerer claims the request, when the request
*  signal aborts, or when the waterfall fails closed.
*
*  Returns null when the dsh host is not ready or the session has no dsh twin
*  (caller treats null as "dsh channel unavailable, proceed with OS popup only"). */
async function dshSubmitApproval(sid, entry, signal) {
	if (!isDshHostReady()) return null;
	if (!getDshSession(sid)) return null;
	try {
		const ctx = await getDshContext();
		const approval = ctx.approval;
		if (!approval) return null;
		const agent = ctx.agents?.get?.(sid);
		if (!agent) return null;
		return await approval.request({
			agent,
			toolName: entry.toolName,
			callId: entry.toolCallId,
			reason: entry.reason || void 0,
			signal
		});
	} catch (e) {
		log.warn({
			err: e?.message,
			sid,
			tool: entry.toolName
		}, "dsh approval bridge failed");
		return null;
	}
}
/** Submit one user question into the dsh user-questions service and wait for
*  the answer. Returns null when the dsh host is not ready, no provider is
*  registered, or the call throws (caller falls back to OS popup). */
async function dshSubmitAsk(sid, questions, signal) {
	if (!isDshHostReady()) return null;
	if (!getDshSession(sid)) return null;
	try {
		const ctx = await getDshContext();
		const userQuestions = ctx.userQuestions;
		if (!userQuestions) return null;
		const agent = ctx.agents?.get?.(sid);
		const items = questions.map((q) => ({
			id: q.id,
			question: q.question,
			options: q.options?.map((o) => ({ label: o.label }))
		}));
		return await userQuestions.ask({
			questions: items,
			agent: agent ?? void 0,
			signal
		});
	} catch (e) {
		const msg = e?.message ?? "";
		if (/NO_PROVIDER/.test(msg)) return null;
		log.warn({
			err: msg,
			sid
		}, "dsh ask bridge failed");
		return null;
	}
}
/** Race the dsh approval waterfall against the OS-popup channel. The first
*  channel to produce a result wins; the other is cancelled via AbortSignal.
*
*  Returns a ResumeValue shaped for the approval site (behavior: allow/deny).
*  If dsh returns null (channel unavailable) or the OS side resolves first,
*  the caller drives resolution normally. */
function raceApproval(sid, entry, osPromise) {
	const dshController = new AbortController();
	let settled = false;
	const dshPromise = dshSubmitApproval(sid, entry, dshController.signal).then((outcome) => {
		if (settled) return void 0;
		if (outcome === null) return void 0;
		settled = true;
		return mapApprovalOutcome(outcome);
	});
	const wrappedOs = osPromise.then((v) => {
		if (settled) return v;
		settled = true;
		dshController.abort();
		return v;
	});
	return {
		promise: Promise.race([dshPromise, wrappedOs]),
		cancelDsh: () => dshController.abort()
	};
}
/** Race the dsh user-questions service against the OS-popup channel for ask
*  parks. Returns a ResumeValue shaped for the ask site (answers map). */
function raceAsk(sid, questions, osPromise) {
	const dshController = new AbortController();
	let settled = false;
	const dshPromise = dshSubmitAsk(sid, questions, dshController.signal).then((answer) => {
		if (settled) return void 0;
		if (answer === null) return void 0;
		settled = true;
		return mapAskAnswer(answer);
	});
	const wrappedOs = osPromise.then((v) => {
		if (settled) return v;
		settled = true;
		dshController.abort();
		return v;
	});
	return {
		promise: Promise.race([dshPromise, wrappedOs]),
		cancelDsh: () => dshController.abort()
	};
}
/** Pending non-inline dsh submissions by session id — aborted when the
*  lucky-side channel (OS window / inline card) answers first, so the dsh
*  card is withdrawn and can never double-answer. */
const pendingSubmissions = /* @__PURE__ */ new Map();
function trackSubmission(sid, c) {
	let set = pendingSubmissions.get(sid);
	if (!set) {
		set = /* @__PURE__ */ new Set();
		pendingSubmissions.set(sid, set);
	}
	set.add(c);
	c.signal.addEventListener("abort", () => {
		set?.delete(c);
	}, { once: true });
}
/** Withdraw every pending dsh submission for `sid`. Called by resumeTurn the
*  moment the lucky-side channel claims the parked turn. */
function cancelDshSubmissions(sid) {
	const set = pendingSubmissions.get(sid);
	if (!set) return;
	pendingSubmissions.delete(sid);
	for (const c of set) c.abort();
}
/** Drive the parked turn through the same engine.resume() funnel the lucky
*  frontend uses, consuming the resumed stream in the background — its
*  chunks reach the dsh twin via the pipe's event tap. A stale loser (the
*  lucky channel answered first) gets a null resume and drops out here. */
async function driveResume(sid, resume) {
	try {
		const { ensureEngine } = await import("../agents/coordinator/engine.mjs");
		const resumed = await (await ensureEngine()).resume(sid, {
			sessionId: sid,
			resume,
			streaming: true
		});
		if (typeof resumed !== "string") for await (const _chunk of resumed);
	} catch (e) {
		log.warn({
			err: e?.message,
			sid
		}, "dsh-driven resume failed");
	}
}
/** Submit a NON-inline park to dsh and close the callback loop: when any dsh
*  answerer decides, the mapped verdict resumes the parked lucky turn. Fire
*  and forget from the pipe — the lucky-side channel wins the race by
*  cancelling the tracked controller (single-consumer). */
function dshApprovalLoop(sid, entry) {
	const c = new AbortController();
	trackSubmission(sid, c);
	dshSubmitApproval(sid, entry, c.signal).then((outcome) => {
		if (outcome !== null) driveResume(sid, mapApprovalOutcome(outcome));
	}).catch((err) => {
		log.warn({
			err: err?.message,
			sid
		}, "dsh approval loop failed");
	});
}
/** Ask-channel twin of {@link dshApprovalLoop}. */
function dshAskLoop(sid, questions) {
	const c = new AbortController();
	trackSubmission(sid, c);
	dshSubmitAsk(sid, questions, c.signal).then((answer) => {
		if (answer !== null) driveResume(sid, mapAskAnswer(answer));
	}).catch((err) => {
		log.warn({
			err: err?.message,
			sid
		}, "dsh ask loop failed");
	});
}
function mapApprovalOutcome(outcome) {
	switch (outcome) {
		case "allowed-once": return { behavior: "allow" };
		case "rejected": return { behavior: "deny" };
		case "cancelled": return { behavior: "deny" };
		case "unavailable": return { behavior: "deny" };
		default: return { behavior: "deny" };
	}
}
function mapAskAnswer(answer) {
	const answers = {};
	for (const a of answer.answers) answers[a.id] = a.selected[0] ?? a.custom ?? "";
	return { answers };
}
//#endregion
export { cancelDshSubmissions, dshApprovalLoop, dshAskLoop, dshSubmitApproval, dshSubmitAsk, raceApproval, raceAsk };
