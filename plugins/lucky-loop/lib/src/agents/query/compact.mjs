import { init_config, loadConfig } from "../../config/index.mjs";
import { EVENTS, dispatch } from "../../services/bootstrap/events.mjs";
import { countTokens } from "../../utils/token/count.mjs";
import { extractText, getMsgType } from "../graph/types.mjs";
import { stripCompactionMarkers } from "../graph/sanitize.mjs";
import { estimateTokens } from "../graph/cache.mjs";
import { SUMMARY_END_MARKER, compactionThresholdTokens } from "../core/compression-constants.mjs";
import { buildStaticFallbackSummary, compactMessages } from "../graph/compact.mjs";
import "../graph/index.mjs";
import { repairMessageSequence, sanitizeContentBlocks } from "../core/message-filter.mjs";
import { sleep } from "./breaker.mjs";
import { bumpFallback, bumpIneffective, clearCooldown, flagAwaitingRealUsage, isAutomaticBlocked, isInCooldown, recordFailure } from "../core/compression-state.mjs";
import { compressionLock } from "../core/compression-lock.mjs";
import { formatCompactSummary, getCompactPrompt } from "../core/prompt.mjs";
import { HumanMessage } from "@langchain/core/messages";
//#region src/agents/query/compact.ts
/** Compaction path (rewritten compactContext, no Command wrapper). */
init_config();
const TOOL_LOOP_THRESHOLD = 3;
function toolFingerprint(ai) {
	const calls = ai?.tool_calls ?? [];
	if (!calls.length) return "";
	return calls.map((c) => `${c?.name ?? ""}::${JSON.stringify(c?.args ?? {})}`).sort().join("|");
}
function detectToolLoop(msgs) {
	let streak = 0, lastFp = "";
	for (let i = msgs.length - 1; i >= 0; i--) {
		if (getMsgType(msgs[i]) !== "ai") continue;
		const fp = toolFingerprint(msgs[i]);
		if (!fp) break;
		if (fp !== lastFp) {
			if (lastFp === "") lastFp = fp;
			else break;
		}
		streak++;
		if (streak >= TOOL_LOOP_THRESHOLD) return true;
	}
	return false;
}
/** Replace the message list with a compacted summary + token-budgeted tail,
*  re-attaching recently-read files (CC `createPostCompactFileAttachments`).
*  An async generator: yields `progress` chunks so the client's compaction
*  bar animates on every path (in-turn auto, preflight, SSE) — the caller
*  `yield*`s it and receives the result as the generator's return value. */
async function* runCompaction(state, ctx, opts) {
	const sid = state.sessionId;
	const lockHandle = await compressionLock.acquire(sid);
	try {
		if (isInCooldown(sid) || isAutomaticBlocked(sid)) return {
			compacted: false,
			metadata: {
				...state.metadata,
				needsCompaction: false
			}
		};
		const cfg = loadConfig();
		const tokenEst = (s) => countTokens(s);
		const prompt = getCompactPrompt(typeof opts.compactPrompt === "string" && opts.compactPrompt.length > 0 ? opts.compactPrompt : void 0, state.metadata?.previousSummary);
		const msgs0 = Array.isArray(state.messages) ? state.messages : [];
		const inputTokens = estimateTokens(msgs0);
		let compactedOut = null;
		if (inputTokens + ctx.maxTokens <= ctx.contextWindow) {} else try {
			const llmCall = async (m) => {
				const { invokeWithPTLRetry } = await import("../core/compact-ptl.mjs");
				const res = await invokeWithPTLRetry(m, (mm) => ctx.llmNostream.invoke(sanitizeContentBlocks(repairMessageSequence(mm))));
				try {
					const { recordAuxUsage } = await import("../checkpoint/index.mjs");
					recordAuxUsage(sid, "compact", res, ctx.llmNostream?.model ?? null);
				} catch {}
				return res;
			};
			compactedOut = yield* progressRamp(compactMessages(msgs0, prompt, llmCall, {
				thresholdTokens: compactionThresholdTokens(ctx.contextWindow, ctx.maxTokens, cfg.compaction.threshold),
				contextWindow: ctx.contextWindow,
				summaryMaxTokens: cfg.compaction.summaryMaxTokens,
				toolOutputTrimChars: cfg.compaction.toolOutputTrimChars,
				tokenCount: tokenEst
			}), .2, 8e3);
		} catch (e) {
			const msg = (e?.message ?? "").toLowerCase();
			const isAuth = /401|403|auth|unauthorized|forbidden|invalid.*key|api.*key/i.test(msg);
			const isTimeout = /etimedout|timed?\s*out|timeout/i.test(msg);
			const isNet = /(?:econn|enotfound|eai_again|fetch failed|socket hang up|stream.*closed|aborted)/i.test(msg);
			if (isAuth || isTimeout || isNet) {
				recordFailure(sid, e.message ?? String(e), isAuth ? "auth" : isTimeout ? "timeout" : "network");
				return {
					compacted: false,
					metadata: {
						...state.metadata,
						needsCompaction: false
					}
				};
			}
			bumpFallback(sid);
			recordFailure(sid, e.message ?? String(e), "generic", cfg.compaction.cooldownSeconds ?? 60);
			const fbTail = keepRecentByTokensLocal(msgs0, cfg.compaction.keepRecentTokens);
			compactedOut = [new HumanMessage({
				content: `${buildStaticFallbackSummary(msgs0)}\n\n${SUMMARY_END_MARKER}`,
				id: "__compaction_summary__",
				additional_kwargs: {
					kind: "compaction_summary",
					summarized: msgs0.length - fbTail.length
				}
			}), ...fbTail];
		}
		let finalMessages = compactedOut ?? msgs0;
		const summaryMsg = compactedOut?.find((m) => m.id === "__compaction_summary__");
		const summary = summaryMsg ? stripCompactionMarkers(extractText(summaryMsg.content || "")) : void 0;
		if (summaryMsg && summary) summaryMsg.additional_kwargs = {
			...summaryMsg.additional_kwargs ?? {},
			summary,
			before: msgs0.length,
			after: finalMessages.length
		};
		if (compactedOut) {
			clearCooldown(sid);
			flagAwaitingRealUsage(sid);
			const summarized = summaryMsg?.additional_kwargs?.summarized;
			dispatch(EVENTS.COMPACTION_DONE, {
				sessionId: sid,
				before: msgs0.length,
				after: finalMessages.length,
				...summary ? { summary } : {},
				...typeof summarized === "number" ? { summarized } : {},
				trigger: "auto"
			});
			finalMessages = await reattachFiles(state.sessionId, finalMessages);
		} else bumpIneffective(sid);
		return {
			messages: finalMessages,
			compacted: !!compactedOut,
			metadata: {
				...state.metadata,
				needsCompaction: false,
				previousSummary: summary ? formatCompactSummary(summary) : void 0,
				compactionSummaryAt: Date.now(),
				preCompactionCount: msgs0.length
			}
		};
	} finally {
		lockHandle.release();
	}
}
/** keepRecentByTokens lives in graph/cache.ts; the loop only needs it for the
*  truncation fallback + the fireSessionEnd older-slice. A local copy avoids
*  exporting an internal helper. */
function keepRecentByTokensLocal(msgs, tokenBudget) {
	return estimateTokens(msgs) <= tokenBudget ? msgs : msgs.slice(Math.floor(msgs.length / 2));
}
/** Re-attach recently-read files after compaction (CC
*  `createPostCompactFileAttachments` fast-resume parity), plus the plan-file
*  reference (CC `createPlanAttachmentIfNeeded`). Shared by the auto path
*  (below) and the manual `/compact` path (coordinator/compact.ts). */
async function reattachFiles(sessionId, finalMessages) {
	try {
		const { pickFastResumePaths, POST_COMPACT_MAX_TOKENS_PER_FILE, POST_COMPACT_TOKEN_BUDGET } = await import("../../services/session/read-state.mjs");
		const { readFile, resolveMaxTokens } = await import("../../services/filesystem/index.mjs");
		const tail = finalMessages.filter((m) => m.id !== "__compaction_summary__");
		const preservedPaths = /* @__PURE__ */ new Set();
		for (const m of tail) {
			const tcs = m.tool_calls;
			if (Array.isArray(tcs)) {
				for (const tc of tcs) if (tc?.args?.file_path) preservedPaths.add(tc.args.file_path);
			}
		}
		const candidates = pickFastResumePaths(sessionId, preservedPaths);
		const tokenEst = (s) => countTokens(s);
		const perFileCap = Math.min(POST_COMPACT_MAX_TOKENS_PER_FILE, resolveMaxTokens());
		const resumed = [];
		let used = 0;
		for (const path of candidates) {
			if (used >= POST_COMPACT_TOKEN_BUDGET) break;
			let raw;
			try {
				raw = await readFile(path, sessionId, { tokens: perFileCap });
			} catch {
				continue;
			}
			if (!raw || raw.startsWith("Error:")) continue;
			const capped = capByTokensLocal(raw, perFileCap, tokenEst);
			const tok = tokenEst(capped);
			if (used + tok > POST_COMPACT_TOKEN_BUDGET) continue;
			resumed.push({
				path,
				content: capped
			});
			used += tok;
		}
		let planPath;
		try {
			const { getPlan, getPlanFilePath } = await import("../../utils/plans.mjs");
			if (await getPlan(sessionId)) planPath = getPlanFilePath(sessionId);
		} catch {}
		if (!resumed.length && !planPath) return finalMessages;
		const body = resumed.map(({ path, content }) => `--- ${path} ---\n${content}`).join("\n\n");
		const resumeMsg = new HumanMessage({
			content: `[Fast resume after compaction — recently read files re-attached for context]\n\n${body}`,
			id: "__compaction_resume__",
			additional_kwargs: {
				kind: "compaction_resume",
				...planPath ? { planPath } : {}
			}
		});
		const summaryMsg = finalMessages.find((m) => m.id === "__compaction_summary__");
		return summaryMsg ? [
			summaryMsg,
			resumeMsg,
			...tail
		] : [resumeMsg, ...tail];
	} catch (e) {
		(await logger()).warn({ err: e.message }, "fast-resume attachment failed (non-fatal)");
		return finalMessages;
	}
}
function capByTokensLocal(text, maxTokens, tokenEst) {
	if (tokenEst(text) <= maxTokens) return text;
	let lo = 0, hi = text.length;
	while (lo < hi) {
		const mid = lo + hi + 1 >> 1;
		if (tokenEst(text.slice(0, mid)) <= maxTokens) lo = mid;
		else hi = mid - 1;
	}
	return text.slice(0, lo).trimEnd() + "…";
}
/** Yield a climbing progress ratio while `work` is pending, then return its
*  result (rethrows on rejection). Replaces the old setInterval ramp — a
*  yield is impossible from a timer callback, so the climb is driven by
*  racing a 200ms sleep against the work promise (cap 0.9, same as before).
* Progress frames removed — frontend has no progress frame. */
async function* progressRamp(work, startRatio, rampMs, stepMs = 200) {
	while (true) {
		const settled = await Promise.race([work.then((v) => ({
			ok: true,
			v
		}), (e) => ({
			ok: false,
			e
		})), sleep(stepMs).then(() => null)]);
		if (settled) {
			if (settled.ok) return settled.v;
			throw settled.e;
		}
	}
}
async function logger() {
	const { default: log } = await import("../../utils/logger.mjs");
	return log("loop");
}
//#endregion
export { compactionThresholdTokens, detectToolLoop, reattachFiles, runCompaction, toolFingerprint };
