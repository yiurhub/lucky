import logger, { init_logger } from "../../utils/logger.mjs";
import { getEffectiveModelConfig } from "../../services/providers/providers.mjs";
import { writeUsageRow } from "../checkpoint/usage.mjs";
import "../checkpoint/index.mjs";
import "../graph/approval.mjs";
import { computeCallCost } from "../../services/usage/cost.mjs";
import { normalizeUsage } from "../../services/usage/normalize.mjs";
import { repairMessageSequence } from "../core/message-filter.mjs";
import { newCaptureHolder, runInCapture } from "./raw-usage-capture.mjs";
import { classifyApiError, isAuthReason } from "./error-classifier.mjs";
import { CircuitBreakerOpen, LLM_TIMEOUT_MS, breakerBeforeInvoke, breakerExhausted, breakerRateLimit, breakerSuccess, isRateLimit, isRetryable, retryDelay, sleep } from "./breaker.mjs";
import { buildToolSet } from "./tools.mjs";
import { preparePayload } from "./payload.mjs";
import { buildPendingApprovals } from "./approvals.mjs";
import { recordPromptTokens } from "../core/compression-state.mjs";
import { AIMessage } from "@langchain/core/messages";
import crypto from "crypto";
//#region src/agents/query/call-model.ts
/** callModel: streaming + non-streaming variants + post-response finalize. */
init_logger();
const log = logger("loop");
/** CC `API_ERROR_MESSAGE_PREFIX` parity (errors.ts:54). All user-visible API
*  errors use this prefix, NOT "LLM failed:" — matching CC's format so the
*  agent's error surfaces read identically to CC. */
const API_ERROR = "API Error";
/** Helper to build IResponseMessage frames. */
function buildFrame(type, data, msgId, conversationId, turnId) {
	return {
		type,
		data,
		msg_id: msgId,
		conversation_id: conversationId,
		turn_id: turnId
	};
}
/** One-line summary of a tool call's parameters. */
function buildParamSummary(input) {
	const keys = Object.keys(input);
	if (keys.length === 0) return "";
	const first = keys[0];
	const v = input[first];
	if (typeof v === "string") return v.slice(0, 100);
	if (typeof v === "number" || typeof v === "boolean") return `${first}=${v}`;
	return JSON.stringify(v).slice(0, 100);
}
function callModelError(e, sessionId) {
	if (e?.name === "CircuitBreakerOpen") return {
		ok: false,
		done: true,
		fallback: "breaker",
		errors: [{
			node: "callModel",
			message: `${API_ERROR}: Temporarily unavailable (circuit breaker open)`,
			timestamp: Date.now()
		}]
	};
	const c = classifyApiError(e);
	const ts = Date.now();
	if (c.shouldCompress) {
		log.warn({
			sessionId,
			reason: c.reason
		}, `${c.reason} — routing to compact`);
		return {
			ok: false,
			needsCompaction: true,
			fallback: "overflow",
			errors: [{
				node: "callModel",
				message: `${API_ERROR}: ${c.reason} — compacting`,
				timestamp: ts
			}]
		};
	}
	if (c.reason === "content_policy_blocked") return {
		ok: false,
		done: true,
		errors: [{
			node: "callModel",
			message: `${API_ERROR}: ${c.message || "Content policy violation"}`,
			timestamp: ts,
			code: "moderation"
		}]
	};
	if (c.reason === "billing") return {
		ok: false,
		done: true,
		errors: [{
			node: "callModel",
			message: `${API_ERROR}: Credit balance is too low`,
			timestamp: ts,
			code: "insufficient_balance"
		}]
	};
	if (c.reason === "ssl_cert_verification") return {
		ok: false,
		done: true,
		errors: [{
			node: "callModel",
			message: `${API_ERROR}: TLS certificate verification failed — check your proxy/CA certificate`,
			timestamp: ts,
			code: "ssl_cert"
		}]
	};
	if (isAuthReason(c.reason)) return {
		ok: false,
		done: true,
		fallback: "auth",
		errors: [{
			node: "callModel",
			message: `${API_ERROR}: Authentication error · This may be a temporary network issue, please try again`,
			timestamp: ts
		}]
	};
	if (c.reason === "model_not_found") return {
		ok: false,
		done: true,
		fallback: "auth",
		errors: [{
			node: "callModel",
			message: `${API_ERROR}: Model not available. Run /model to pick a different model.`,
			timestamp: ts
		}]
	};
	if (c.shouldFallback && (c.reason === "rate_limit" || c.reason === "upstream_rate_limit")) return {
		ok: false,
		done: true,
		fallback: "ratelimit",
		errors: [{
			node: "callModel",
			message: `${API_ERROR}: Request rejected (429) · ${c.message || "this may be a temporary capacity issue"}`,
			timestamp: ts
		}]
	};
	return {
		ok: false,
		done: true,
		errors: [{
			node: "callModel",
			message: `${API_ERROR}: ${c.message}`,
			timestamp: ts
		}]
	};
}
/** Streaming callModel: drives `llm.stream()` directly and emits the same
*  `StreamChunk` variants the graph's streamMode used to derive. Retry /
*  timeout / circuit-breaker wrap the stream creation; `retry` chunks ride
*  the `onChunk` side-channel. */
async function* callModelStream(state, ctx, opts) {
	const breakerKey = String(ctx.llmStream?.model ?? ctx.llmNostream?.model ?? state.sessionId ?? "default");
	const prepared = await preparePayload(state, ctx);
	if (prepared.inputTokens + ctx.maxTokens > ctx.contextWindow) {
		log.info({
			sessionId: state.sessionId,
			inputTokens: prepared.inputTokens
		}, "proactive compaction: next call would overflow");
		return {
			ok: false,
			needsCompaction: true,
			fallback: "overflow",
			inputTokens: prepared.inputTokens,
			orphanRemovals: prepared.orphanRemovals
		};
	}
	const llmWithTools = ctx.llmStream.bindTools(buildToolSet(opts));
	const payload = ctx.transport.prepareMessages(repairMessageSequence(prepared.messagesForLLM));
	const toolAcc = /* @__PURE__ */ new Map();
	const emittedToolIds = /* @__PURE__ */ new Set();
	let lastAiId = null;
	let acc;
	let lastErr = null;
	const sid = state.sessionId;
	const turnMsgId = crypto.randomUUID();
	breakerBeforeInvoke(breakerKey);
	let callStart = 0;
	for (let attempt = 0; attempt < 10; attempt++) {
		callStart = Date.now();
		try {
			const holder = newCaptureHolder();
			const stream = await runInCapture(holder, () => llmWithTools.stream(payload, {
				timeout: LLM_TIMEOUT_MS,
				signal: opts.signal
			}));
			const staleMs = isReasoningModel(ctx.llmStream?.model) ? STALE_REASONING_MS : STALE_DEFAULT_MS;
			const guarded = staleGuard(stream[Symbol.asyncIterator](), staleMs, opts.signal, () => resetStaleStreak(breakerKey));
			for await (const chunk of guarded) {
				if (opts.signal?.aborted) return {
					ok: false,
					done: true
				};
				acc = acc ? acc.concat(chunk) : chunk;
				const msg = chunk;
				if (msg.id && msg.id !== lastAiId) lastAiId = msg.id;
				const blocks = Array.isArray(msg.content) ? msg.content : [];
				if (typeof msg.content === "string" && msg.content.length > 0) {
					const data = msg.content;
					yield buildFrame("content", data, lastAiId || turnMsgId, sid);
				}
				for (const b of blocks) {
					if (b.thinking) yield buildFrame("thinking", {
						content: b.thinking,
						status: "thinking"
					}, lastAiId || turnMsgId, sid);
					if (b.text) {
						const data = b.text;
						yield buildFrame("content", data, lastAiId || turnMsgId, sid);
					}
				}
				const ak = msg.additional_kwargs ?? {};
				const rk = typeof ak.reasoning_content === "string" ? ak.reasoning_content : typeof ak.reasoning === "string" ? ak.reasoning : "";
				if (rk) yield buildFrame("thinking", {
					content: rk,
					status: "thinking"
				}, lastAiId || turnMsgId, sid);
				const tcc = msg.tool_call_chunks;
				if (Array.isArray(tcc)) {
					for (const tc of tcc) {
						const idx = tc.index ?? 0;
						const a = toolAcc.get(idx) || {};
						if (tc.id) a.id = tc.id;
						if (tc.name) a.name = tc.name;
						if (tc.args) a.argsStr = (a.argsStr ?? "") + String(tc.args ?? "");
						toolAcc.set(idx, a);
					}
					for (const [_idx, a] of toolAcc) {
						if (!a.name || !a.argsStr) continue;
						const tcId = a.id || `tool_${_idx}`;
						if (emittedToolIds.has(tcId)) continue;
						try {
							const input = JSON.parse(a.argsStr);
							if (typeof input !== "object" || !input || Object.keys(input).length === 0) continue;
							emittedToolIds.add(tcId);
							if (opts.toolState) {
								const item = {
									call_id: tcId,
									name: a.name,
									description: a.argsStr || buildParamSummary(input),
									render_output_as_markdown: true,
									status: "Executing"
								};
								opts.toolState.set(tcId, item);
								yield buildFrame("tool_call", {
									call_id: tcId,
									name: a.name,
									args: input,
									input,
									description: item.description,
									status: "running"
								}, lastAiId || turnMsgId, sid);
							}
						} catch {}
					}
				}
			}
			breakerSuccess(breakerKey);
			await holder.settled;
			const latencyMs = Date.now() - callStart;
			return await finalizeCallModel(state, ctx, finalizeResponse(acc), prepared, opts, latencyMs, holder.usage);
		} catch (e) {
			lastErr = e;
			if (opts.signal?.aborted || e.name === "AbortError") return {
				ok: false,
				done: true
			};
			if (e instanceof StaleStreamError && bumpStaleStreak(breakerKey)) {
				const n = staleStreak.get(breakerKey) ?? STALE_GIVEUP_THRESHOLD;
				const giveup = /* @__PURE__ */ new Error(`Provider has been unresponsive (no response received) for ${n} consecutive stale attempts — aborting this call to avoid an indefinite stall. Switch models or start a new session, then retry.`);
				giveup.name = "RuntimeError";
				writeFailedCallUsage(state, ctx, giveup, Date.now() - callStart);
				return callModelError(giveup, state.sessionId);
			}
			if (!isRetryable(e)) {
				writeFailedCallUsage(state, ctx, e, Date.now() - callStart);
				return callModelError(e, state.sessionId);
			}
			const retryReason = classifyApiError(e).reason;
			if ((retryReason === "overloaded" || retryReason === "server_error") && attempt >= 3) {
				writeFailedCallUsage(state, ctx, e, Date.now() - callStart);
				return callModelError(e, state.sessionId);
			}
			const delay = retryDelay(e, attempt);
			if (isRateLimit(e)) {
				if (breakerRateLimit(breakerKey, e)) return callModelError(new CircuitBreakerOpen(e.message.slice(0, 200)), state.sessionId);
			}
			if (attempt < 9) {
				const data = {
					content: `Retrying (${attempt + 1}/10)…`,
					type: "warning"
				};
				opts.onChunk?.(buildFrame("tips", data, turnMsgId, state.sessionId));
				await sleep(delay);
			}
		}
	}
	breakerExhausted(breakerKey, lastErr);
	writeFailedCallUsage(state, ctx, lastErr, Date.now() - callStart);
	return classifyRetryExhausted(lastErr, state.sessionId, "LLM stream failed");
}
/** Retry-exhausted terminal: a rate-limit storm becomes a failover trigger
*  (hermes: rate-limited → `_try_activate_fallback`). Auth failures reach
*  `callModelError`'s auth branch the same way — also a failover trigger. */
function classifyRetryExhausted(lastErr, sessionId, fallbackText) {
	if (lastErr && isRateLimit(lastErr)) return {
		ok: false,
		done: true,
		fallback: "ratelimit",
		errors: [{
			node: "callModel",
			message: `LLM failed: ${lastErr.message}`,
			timestamp: Date.now()
		}]
	};
	return callModelError(lastErr ?? new Error(fallbackText), sessionId);
}
/** Stale-stream watchdog (Hermes `_check_stale_giveup` / `chat_completion_helpers.py:302-346`
*  parity). Replaces the fixed 120s overall timeout with a no-chunk watchdog:
*  if the stream produces no chunk within `staleMs`, the call is "stale" and
*  aborted → classified as timeout → retry / failover. Reasoning models get a
*  higher floor (multi-minute thinking phases legitimately pause the stream).
*  Five consecutive stale fires the cross-call stale circuit breaker — the
*  error carries the "consecutive stale attempts" text the classifier maps to
*  a non-retryable + shouldFallback timeout (immediate failover). */
const STALE_DEFAULT_MS = 9e4;
const STALE_REASONING_MS = 18e4;
/** Hermes `HERMES_STREAM_STALE_GIVEUP` parity — consecutive stale streams
*  before the cross-call circuit breaker aborts. Env-overridable. */
const STALE_GIVEUP_THRESHOLD = (() => {
	const v = parseInt(process.env.HERMES_STREAM_STALE_GIVEUP ?? "", 10);
	return Number.isFinite(v) && v > 0 ? v : 5;
})();
const staleStreak = /* @__PURE__ */ new Map();
var StaleStreamError = class extends Error {
	constructor(ms) {
		super(`stream stale — no chunk for ${Math.round(ms / 1e3)}s`);
		this.name = "StaleStreamError";
	}
};
function isReasoningModel(modelId) {
	if (!modelId) return false;
	const m = modelId.toLowerCase();
	return /o1|o3|o4|reasoning|think|deepseek-r|r1|qwq|deepresearch|grok-4|m2|max/.test(m);
}
/** Wrap an async iterator so a gap longer than `staleMs` between chunks aborts
*  the stream with StaleStreamError. Aborts cleanly on the caller's signal. */
async function* staleGuard(iter, staleMs, signal, onChunk) {
	let last = Date.now();
	while (true) {
		if (signal?.aborted) return;
		const remaining = Math.max(5e3, staleMs - (Date.now() - last));
		let timer;
		const timeout = new Promise((_, rej) => {
			timer = setTimeout(() => rej(new StaleStreamError(remaining)), remaining);
		});
		try {
			const step = iter.next();
			const r = await Promise.race([step, timeout]);
			if (timer) clearTimeout(timer);
			if (r.done) return;
			last = Date.now();
			onChunk();
			yield r.value;
		} catch (e) {
			if (timer) clearTimeout(timer);
			throw e;
		}
	}
}
/** Record a stale fire on `breakerKey`; returns true when the cross-call stale
*  circuit breaker trips (STALE_GIVEUP_THRESHOLD consecutive) — the caller
*  then rewrites the error to carry the "consecutive stale attempts" text the
*  classifier maps to non-retryable + shouldFallback. Resets on a clean chunk. */
function bumpStaleStreak(breakerKey) {
	const n = (staleStreak.get(breakerKey) ?? 0) + 1;
	staleStreak.set(breakerKey, n);
	return n >= STALE_GIVEUP_THRESHOLD;
}
function resetStaleStreak(breakerKey) {
	staleStreak.delete(breakerKey);
}
function extractFailureStatus(error) {
	const e = error ?? {};
	const direct = e?.status ?? e?.statusCode ?? e?.response?.status ?? e?.response?.statusCode;
	if (typeof direct === "number" && direct >= 400 && direct < 600) return direct;
	const m = String(e?.message ?? "").toLowerCase();
	if (/429|rate\s*limit|quota|over\s*limit|too\s*many\s*requests/i.test(m)) return 429;
	if (/401|unauthorized|invalid.*api.?key|api.?key.*invalid/i.test(m)) return 401;
	if (/403|forbidden/i.test(m)) return 403;
	if (/413|payload.*too\s*large|request.*too\s*large/i.test(m)) return 413;
	if (/400|bad\s*request|invalid\s*request/i.test(m)) return 400;
	if (/502|503|504|overloaded|upstream|server\s*error|unavailable|temporarily|maintenance/i.test(m)) return 503;
	if (/timeout|timed\s*out|etimedout|socket\s*hang|econn/i.test(m)) return 504;
	if (/context|prompt.*long|token.*limit|maximum\s*context/i.test(m)) return 400;
	return 500;
}
/** Record a FAILED LLM call in the global usage store (statusCode != 200).
*  Success rows come from `finalizeCallModel`; this covers the error paths so
*  /provider-stats successRate and /request-logs statusCode filters see real
*  numbers. Tokens/cost are unknown on a failure — nulls. Best-effort. */
function writeFailedCallUsage(state, ctx, error, latencyMs) {
	try {
		const modelName = ctx.llmStream?.model ?? ctx.llmNostream?.model ?? null;
		const now = Date.now();
		writeUsageRow(state.sessionId, {
			messageId: `err_${now}_${Math.random().toString(36).slice(2, 8)}`,
			threadId: state.sessionId,
			createdAt: now,
			totalTokens: null,
			inputTokens: null,
			outputTokens: null,
			cacheRead: null,
			cacheWrite: null,
			reasoningTokens: null,
			model: typeof modelName === "string" && modelName ? modelName : null,
			provider: modelName ? getEffectiveModelConfig(modelName)?.provider ?? null : null,
			latencyMs,
			statusCode: extractFailureStatus(error),
			inputTokenSemantics: null,
			inputCostUsd: null,
			outputCostUsd: null,
			cacheReadCostUsd: null,
			cacheWriteCostUsd: null,
			totalCostUsd: null,
			task: "main"
		});
	} catch {}
}
/** Non-streaming callModel: same payload + retry, single `invoke`. Used by
*  the non-stream turn driver. */
async function callModelInvoke(state, ctx, opts) {
	const prepared = await preparePayload(state, ctx);
	if (prepared.inputTokens + ctx.maxTokens > ctx.contextWindow) return {
		ok: false,
		needsCompaction: true,
		fallback: "overflow",
		inputTokens: prepared.inputTokens,
		orphanRemovals: prepared.orphanRemovals
	};
	const llmWithTools = ctx.llmNostream.bindTools(buildToolSet(opts));
	const payload = ctx.transport.prepareMessages(repairMessageSequence(prepared.messagesForLLM));
	let lastErr = null;
	const breakerKey = String(ctx.llmNostream?.model ?? ctx.llmStream?.model ?? state.sessionId ?? "default");
	const turnMsgId = crypto.randomUUID();
	breakerBeforeInvoke(breakerKey);
	let callStart = 0;
	for (let attempt = 0; attempt < 10; attempt++) {
		callStart = Date.now();
		try {
			const p = llmWithTools.invoke(payload, {
				timeout: LLM_TIMEOUT_MS,
				signal: opts.signal
			});
			const timeout = new Promise((_, reject) => setTimeout(() => reject(/* @__PURE__ */ new Error(`LLM timeout after ${LLM_TIMEOUT_MS / 1e3}s`)), LLM_TIMEOUT_MS + 5e3));
			const response = await Promise.race([p, timeout]);
			const latencyMs = Date.now() - callStart;
			breakerSuccess(breakerKey);
			return await finalizeCallModel(state, ctx, response, prepared, opts, latencyMs);
		} catch (e) {
			lastErr = e;
			if (opts.signal?.aborted || e.name === "AbortError") return {
				ok: false,
				done: true
			};
			if (!isRetryable(e)) {
				writeFailedCallUsage(state, ctx, e, Date.now() - callStart);
				return callModelError(e, state.sessionId);
			}
			const retryReason = classifyApiError(e).reason;
			if ((retryReason === "overloaded" || retryReason === "server_error") && attempt >= 3) {
				writeFailedCallUsage(state, ctx, e, Date.now() - callStart);
				return callModelError(e, state.sessionId);
			}
			const delay = retryDelay(e, attempt);
			if (isRateLimit(e)) {
				if (breakerRateLimit(breakerKey, e)) return callModelError(new CircuitBreakerOpen(e.message.slice(0, 200)), state.sessionId);
			}
			if (attempt < 9) {
				const data = {
					content: `Retrying (${attempt + 1}/10)…`,
					type: "warning"
				};
				opts.onChunk?.(buildFrame("tips", data, turnMsgId, state.sessionId));
				await sleep(delay);
			}
		}
	}
	breakerExhausted(breakerKey, lastErr);
	writeFailedCallUsage(state, ctx, lastErr, Date.now() - callStart);
	return classifyRetryExhausted(lastErr, state.sessionId, "LLM invoke failed");
}
/** Merge a streamed chunk chain into a concrete AIMessage with parsed
*  tool_calls. Always rebuilt from `tool_call_chunks` (the raw streamed
*  source) — NOT from langchain's aggregated `a.tool_calls`, which mints
*  fresh uuids for ids the provider omitted. */
function finalizeResponse(acc) {
	if (!acc) return new AIMessage({ content: "" });
	const a = acc;
	const chunks = Array.isArray(a.tool_call_chunks) ? a.tool_call_chunks : [];
	let toolCalls;
	if (chunks.length) {
		const byIdx = /* @__PURE__ */ new Map();
		for (const tc of chunks) {
			const idx = tc.index ?? 0;
			const e = byIdx.get(idx) || {};
			if (tc.id) e.id = tc.id;
			if (tc.name) e.name = tc.name;
			if (tc.args) e.argsStr = (e.argsStr ?? "") + String(tc.args ?? "");
			byIdx.set(idx, e);
		}
		toolCalls = [];
		for (const [idx, e] of byIdx) {
			let args = {};
			try {
				args = JSON.parse(e.argsStr ?? "{}");
			} catch {}
			toolCalls.push({
				id: e.id ?? `tool_${idx}`,
				name: e.name ?? "tool",
				args
			});
		}
	} else if (Array.isArray(a.tool_calls) && a.tool_calls.length) toolCalls = a.tool_calls;
	return new AIMessage({
		content: a.content,
		additional_kwargs: a.additional_kwargs,
		usage_metadata: a.usage_metadata,
		id: a.id,
		tool_calls: toolCalls
	});
}
/** Shared post-response work: stamp the wall-clock `createdAt`, record prompt
*  tokens for compaction effectiveness tracking, write a per-call row to the
*  global usage store (C2), build the approval gate. */
async function finalizeCallModel(state, _ctx, response, prepared, opts, latencyMs = null, rawUsage = null) {
	const raw = response;
	if (raw && typeof raw === "object") {
		if (!raw.additional_kwargs || typeof raw.additional_kwargs !== "object") raw.additional_kwargs = {};
		if (typeof raw.additional_kwargs.createdAt !== "number") raw.additional_kwargs.createdAt = Date.now();
	}
	try {
		const usage = raw?.usage_metadata ?? {};
		const norm = rawUsage ? normalizeUsage(rawUsage, "anthropic-messages") : null;
		const inputTok = norm ? norm.inputTokens + norm.cacheRead + norm.cacheWrite : typeof usage.input_tokens === "number" ? usage.input_tokens : null;
		const outputTok = norm ? norm.outputTokens : typeof usage.output_tokens === "number" ? usage.output_tokens : null;
		const cacheRead = norm ? norm.cacheRead : typeof usage.input_token_details?.cache_read === "number" ? usage.input_token_details.cache_read : null;
		const cacheWrite = norm ? norm.cacheWrite : typeof usage.input_token_details?.cache_creation === "number" ? usage.input_token_details.cache_creation : null;
		const reasoningTokens = norm ? norm.reasoningTokens : typeof usage.output_token_details?.reasoning_tokens === "number" ? usage.output_token_details.reasoning_tokens : typeof usage.output_token_details?.reasoning === "number" ? usage.output_token_details.reasoning : null;
		const totalTok = norm ? (inputTok ?? 0) + (outputTok ?? 0) : typeof usage.total_tokens === "number" ? usage.total_tokens : (inputTok ?? 0) + (outputTok ?? 0);
		const promptTokens = inputTok != null && inputTok > 0 ? inputTok : typeof usage.total_tokens === "number" ? Math.max(0, usage.total_tokens - (usage.output_tokens ?? 0)) : 0;
		if (promptTokens > 0 && state.sessionId) recordPromptTokens(state.sessionId, promptTokens, Math.floor(_ctx.contextWindow * .92), promptTokens);
		const msgId = response.id;
		if (state.sessionId && typeof msgId === "string" && msgId) {
			const requestedModel = _ctx.llmStream?.model ?? _ctx.llmNostream?.model ?? null;
			const modelName = raw?.response_metadata?.model_name ?? raw?.response_metadata?.model ?? (typeof requestedModel === "string" && requestedModel ? requestedModel : null);
			const fresh = inputTok != null ? Math.max(0, inputTok - (cacheRead ?? 0) - (cacheWrite ?? 0)) : Math.max(0, totalTok - (outputTok ?? 0));
			const provider = modelName ? getEffectiveModelConfig(modelName)?.provider ?? null : null;
			const costs = computeCallCost(modelName, fresh, outputTok ?? 0, cacheRead ?? 0, cacheWrite ?? 0);
			writeUsageRow(state.sessionId, {
				messageId: msgId,
				threadId: state.sessionId,
				createdAt: raw?.additional_kwargs?.createdAt ?? Date.now(),
				totalTokens: totalTok,
				inputTokens: inputTok,
				outputTokens: outputTok,
				cacheRead,
				cacheWrite,
				reasoningTokens,
				model: typeof modelName === "string" && modelName ? modelName : null,
				provider,
				latencyMs,
				statusCode: 200,
				inputTokenSemantics: inputTok != null ? 1 : null,
				inputCostUsd: costs.inputCostUsd,
				outputCostUsd: costs.outputCostUsd,
				cacheReadCostUsd: costs.cacheReadCostUsd,
				cacheWriteCostUsd: costs.cacheWriteCostUsd,
				totalCostUsd: costs.totalCostUsd,
				task: "main"
			});
		}
	} catch {}
	const pending = await buildPendingApprovals(response, !!opts.unattended);
	const usage = raw?.usage_metadata ?? {};
	const norm = rawUsage ? normalizeUsage(rawUsage, "anthropic-messages") : null;
	const inputTok = norm ? norm.inputTokens + norm.cacheRead + norm.cacheWrite : typeof usage.input_tokens === "number" ? usage.input_tokens : null;
	const outputTok = norm ? norm.outputTokens : typeof usage.output_tokens === "number" ? usage.output_tokens : null;
	return {
		ok: true,
		response,
		pendingApprovals: pending,
		acceptEdits: opts.mode === "accept-edits",
		orphanRemovals: prepared.orphanRemovals,
		usage: inputTok != null && outputTok != null ? {
			input_tokens: inputTok,
			output_tokens: outputTok
		} : void 0
	};
}
//#endregion
export { callModelError, callModelInvoke, callModelStream, finalizeCallModel, finalizeResponse };
