import { getSessionPersona, init_config, loadConfig } from "../../config/index.mjs";
import { getEffectiveModelConfig } from "../../services/providers/providers.mjs";
import { clearTurnMarkers, markTurnInFlight, markTurnInterrupted } from "../../services/session/config.mjs";
import { persistCheckpoint } from "../checkpoint/write.mjs";
import "../checkpoint/index.mjs";
import { getMsgType } from "../graph/types.mjs";
import { estimateTokens } from "../graph/cache.mjs";
import { compactionThresholdTokens } from "../core/compression-constants.mjs";
import "../graph/index.mjs";
import "../../services/session/index.mjs";
import { getCheckpointManager } from "../../services/checkpoints/checkpoint-manager.mjs";
import { park } from "./suspended.mjs";
import { getModeSnapshot } from "../core/mode-store.mjs";
import { applyAcceptSession, partitionByMode } from "./approvals.mjs";
import { shouldCompress } from "../core/compression-state.mjs";
import { callModelInvoke, callModelStream } from "./call-model.mjs";
import { executeTools } from "./execute.mjs";
import { detectToolLoop, runCompaction, toolFingerprint } from "./compact.mjs";
import { listAgents, queueCommand } from "../core/registry.mjs";
import { runPreflightCompress } from "./preflight.mjs";
import { IterationBudget } from "./iteration-budget.mjs";
import { buildFallbackRuntime, resolveFallbackChainIds } from "../runtime/fallback.mjs";
import crypto from "crypto";
//#region src/agents/query/turn.ts
init_config();
/** Helper to build IResponseMessage frames. */
function buildFrame(type, data, msgId, conversationId) {
	return {
		type,
		data,
		msg_id: msgId,
		conversation_id: conversationId
	};
}
/** Context size of a message list: the provider-reported `input_tokens` of
*  the latest AI message when available (hermes post-response gate runs on
*  real usage, not estimates), BPE fallback. cache_read + cache_creation are
*  added in — canonical `promptTokens` per `normalizeUsage`. */
function contextTokens(msgs) {
	const um = [...msgs].reverse().find((m) => getMsgType(m) === "ai")?.usage_metadata;
	const real = um?.input_tokens;
	if (typeof real === "number" && real > 0) return real + (um?.input_token_details?.cache_read ?? 0) + (um?.input_token_details?.cache_creation ?? 0);
	return estimateTokens(msgs);
}
/** reviewOutput's logic as a pure function: tool-loop detection + compaction
*  threshold. Returns the state patch + whether compaction should run. */
function reviewOutput(state, ctx) {
	const msgs = Array.isArray(state.messages) ? state.messages : [];
	const lastAi = [...msgs].reverse().find((m) => getMsgType(m) === "ai");
	if (!lastAi) return {
		state: {
			phase: "done",
			errors: [...state.errors ?? [], {
				node: "reviewOutput",
				message: "No AI response",
				timestamp: Date.now()
			}]
		},
		needsCompaction: false
	};
	if (detectToolLoop(msgs)) return {
		state: {
			phase: "done",
			errors: [...state.errors ?? [], {
				node: "reviewOutput",
				message: `Tool loop detected (${toolFingerprint(lastAi)}); turn aborted`,
				timestamp: Date.now()
			}]
		},
		needsCompaction: false
	};
	const totalTokens = contextTokens(msgs);
	const cfg = loadConfig();
	const threshold = compactionThresholdTokens(ctx.contextWindow, ctx.maxTokens, cfg.compaction.threshold);
	const needsCompaction = !!state.metadata?.needsCompaction || totalTokens > threshold;
	return {
		state: {
			phase: needsCompaction ? "compacting" : "reviewing",
			metadata: {
				...state.metadata,
				totalTokens,
				threshold,
				needsCompaction,
				reviewedAt: Date.now()
			}
		},
		needsCompaction
	};
}
async function finalizeTurn(state, opts) {
	const msgs = Array.isArray(state.messages) ? state.messages : [];
	const last = msgs[msgs.length - 1];
	if (last && getMsgType(last) === "ai") {
		const text = typeof last.content === "string" ? last.content : Array.isArray(last.content) ? last.content.filter((p) => p?.type === "text").map((p) => p.text).join("") : "";
		if (text) {
			const registered = new Set(listAgents().map((a) => a.name));
			if (registered.size > 0) {
				const seen = /* @__PURE__ */ new Set();
				for (const m of text.matchAll(/(?:^|\s)@([\w-]+)/g)) {
					const name = m[1];
					if (seen.has(name) || !registered.has(name)) continue;
					seen.add(name);
					queueCommand(name, text);
				}
			}
		}
	}
}
/** Drive one full turn. Yields `StreamChunk` for the client (and `ParkSignal`
*  internally — `pipeTurn` strips those). Returns the final state so the
*  non-stream driver can extract the reply text. */
async function* runTurn(ctx, state0, opts) {
	const state = {
		...state0,
		messages: Array.isArray(state0.messages) ? [...state0.messages] : [],
		errors: [],
		metadata: { ...state0.metadata }
	};
	state.sessionId = opts.sessionId;
	state.personaId = getSessionPersona(opts.sessionId) || "lucky";
	state.phase = "executing";
	state.metadata = {
		...state.metadata,
		compressionAttempts: 0
	};
	let interrupted = false;
	markTurnInFlight(opts.sessionId);
	const toolState = /* @__PURE__ */ new Map();
	const turnMsgId = crypto.randomUUID();
	let totalInputTokens = 0;
	let totalOutputTokens = 0;
	yield* runPreflightCompress(state, ctx, opts);
	const budget = new IterationBudget(opts.maxIterations ?? 500);
	while (true) {
		getCheckpointManager().newTurn();
		const chainIds = resolveFallbackChainIds(opts);
		let activeCtx = ctx;
		let activeModel = chainIds[0] ?? opts.modelId ?? "";
		let activeSig = opts.modelSig ?? "";
		if (!budget.consume()) {
			if (budget.useGrace()) {} else {
				yield buildFrame("error", {
					content: `Iteration budget exhausted (limit ${budget.limit}); stopping the turn.`,
					type: "error"
				}, turnMsgId, opts.sessionId);
				state.errors = [...state.errors ?? [], {
					node: "turn",
					message: "budget_exhausted",
					timestamp: Date.now()
				}];
				state.metadata = {
					...state.metadata,
					terminalReason: "budget_exhausted",
					budgetUsed: budget.used,
					budgetLimit: budget.limit
				};
				break;
			}
		}
		if (opts.signal?.aborted) {
			interrupted = true;
			break;
		}
		if (opts.refreshCtx) {
			const refreshed = await opts.refreshCtx(activeSig);
			if (refreshed) {
				if (refreshed.modelId !== activeModel) yield buildFrame("tips", {
					content: `Switched model from ${activeModel} to ${refreshed.modelId}`,
					type: "info"
				}, turnMsgId, opts.sessionId);
				activeCtx = refreshed.ctx;
				activeModel = refreshed.modelId;
				activeSig = refreshed.sig;
			}
		}
		const threshold = compactionThresholdTokens(activeCtx.contextWindow, activeCtx.maxTokens, loadConfig().compaction.threshold);
		{
			const attempts = state.metadata?.compressionAttempts ?? 0;
			const totalTokens = estimateTokens(state.messages);
			if (shouldCompress(opts.sessionId, totalTokens, threshold, attempts)) {
				yield {
					...buildFrame("tips", {
						content: "Compacting context…",
						type: "info"
					}, turnMsgId, opts.sessionId),
					hidden: true
				};
				const c = yield* runCompaction(state, activeCtx, opts);
				yield buildFrame("tips", {
					content: "Compaction complete",
					type: "info"
				}, turnMsgId, opts.sessionId);
				if (c.metadata) state.metadata = {
					...state.metadata,
					...c.metadata
				};
				if (c.messages) state.messages = c.messages;
				if (c.compacted) budget.refund();
				state.metadata = {
					...state.metadata,
					compressionAttempts: attempts + 1
				};
			}
		}
		let cm;
		for (let i = 0;; i++) {
			try {
				if (i === 0) yield buildFrame("thought", {
					subject: "Thinking",
					description: ""
				}, turnMsgId, opts.sessionId);
				cm = opts.streaming ? yield* callModelStream(state, activeCtx, {
					...opts,
					toolState
				}) : await callModelInvoke(state, activeCtx, opts);
			} catch (e) {
				if (e?.name === "CircuitBreakerOpen" && i < chainIds.length - 1) {
					const next = chainIds[i + 1];
					yield buildFrame("tips", {
						content: `Switched from ${activeModel} to ${next}: ${String(e.message ?? "").slice(0, 160)}`,
						type: "warning"
					}, turnMsgId, opts.sessionId);
					const rt = await buildFallbackRuntime(next, opts);
					activeCtx = rt.ctx;
					activeModel = rt.modelId;
					continue;
				}
				throw e;
			}
			if (!cm.fallback || i >= chainIds.length - 1) break;
			const next = chainIds[i + 1];
			if (cm.fallback === "overflow") {
				const nextCfg = getEffectiveModelConfig(next)?.model;
				if (!nextCfg || (cm.inputTokens ?? 0) + (nextCfg.maxTokens ?? 0) > (nextCfg.contextWindow ?? 0)) break;
			}
			yield buildFrame("tips", {
				content: `Switched from ${activeModel} to ${next}: ${cm.errors?.[0]?.message ?? ""}`,
				type: "warning"
			}, turnMsgId, opts.sessionId);
			const rt = await buildFallbackRuntime(next, opts);
			activeCtx = rt.ctx;
			activeModel = rt.modelId;
		}
		if (cm.orphanRemovals?.length) state.messages = state.messages.filter((m) => !cm.orphanRemovals.some((r) => r.id && m.id === r.id));
		if (cm.errors?.length) {
			state.errors = [...state.errors ?? [], ...cm.errors];
			yield buildFrame("error", {
				content: cm.errors[0]?.message ?? "error",
				type: "error"
			}, turnMsgId, opts.sessionId);
		}
		if (cm.usage) {
			totalInputTokens += cm.usage.input_tokens;
			totalOutputTokens += cm.usage.output_tokens;
		}
		if (cm.needsCompaction) state.metadata = {
			...state.metadata,
			needsCompaction: true
		};
		if (cm.done || !cm.ok) break;
		state.messages = [...state.messages, cm.response];
		await persistCheckpoint(state.sessionId, state, { source: "assistant" });
		state.pendingApprovals = cm.pendingApprovals ?? [];
		if (cm.acceptEdits !== void 0) state.metadata = {
			...state.metadata,
			acceptEdits: cm.acceptEdits
		};
		const last = state.messages[state.messages.length - 1];
		const hasToolCalls = !!last?.tool_calls?.length;
		if (hasToolCalls && state.metadata?.needsCompaction) {
			const attempts = state.metadata?.compressionAttempts ?? 0;
			if (shouldCompress(opts.sessionId, estimateTokens(state.messages), threshold, attempts)) {
				yield {
					...buildFrame("tips", {
						content: "Compacting…",
						type: "info"
					}, turnMsgId, opts.sessionId),
					hidden: true
				};
				const c = yield* runCompaction(state, activeCtx, opts);
				yield buildFrame("tips", {
					content: "Compaction complete",
					type: "info"
				}, turnMsgId, opts.sessionId);
				if (c.metadata) state.metadata = {
					...state.metadata,
					...c.metadata
				};
				if (c.messages) state.messages = c.messages;
				if (c.compacted) budget.refund();
				state.metadata = {
					...state.metadata,
					compressionAttempts: attempts + 1,
					needsCompaction: false
				};
			}
		}
		if (!hasToolCalls) {
			const review = reviewOutput(state, activeCtx);
			Object.assign(state, review.state);
			yield {
				...buildFrame("tips", {
					content: review.needsCompaction ? "Compacting…" : "Reviewing…",
					type: "info"
				}, turnMsgId, opts.sessionId),
				hidden: true
			};
			if (review.needsCompaction) {
				const c = yield* runCompaction(state, activeCtx, opts);
				yield buildFrame("tips", {
					content: "Compaction complete",
					type: "info"
				}, turnMsgId, opts.sessionId);
				if (c.metadata) state.metadata = {
					...state.metadata,
					...c.metadata
				};
				if (c.messages) state.messages = c.messages;
				if (c.compacted) budget.refund();
				continue;
			}
			break;
		}
		if (!last.tool_calls.some((tc) => tc.name === "ask") && (state.pendingApprovals?.length ?? 0) > 0) {
			const mode = getModeSnapshot();
			const { toPrompt, autoApproved } = partitionByMode(state.pendingApprovals, mode);
			const rejected = [];
			let aborted = false;
			if (toPrompt.length > 0) for (const a of toPrompt) {
				const { promise, signal } = park([{
					toolCallId: a.toolCallId,
					toolName: a.toolName,
					args: a.args,
					riskLevel: a.riskLevel,
					reason: a.reason,
					...a.diff ? { diff: a.diff } : {},
					...a.canAlwaysAllow === false ? { canAlwaysAllow: false } : {}
				}]);
				yield signal;
				const resume = await promise;
				if (!resume) {
					aborted = true;
					state.errors = [...state.errors ?? [], {
						node: "approveTool",
						message: "aborted",
						timestamp: Date.now()
					}];
					break;
				}
				if (resume.behavior === "deny") {
					rejected.push({
						toolCallId: a.toolCallId,
						feedback: resume.feedback
					});
					continue;
				}
				if (resume.option === "accept-session") applyAcceptSession(a, resume.destination);
				autoApproved.push(a.toolCallId);
			}
			state.pendingApprovals = [];
			state.metadata = {
				...state.metadata,
				toolRejected: rejected.length > 0,
				autoApproved,
				...rejected.length ? { rejectedToolCalls: rejected } : {}
			};
			if (aborted) break;
		}
		if (state.messages.some((m) => m.tool_calls?.length)) yield buildFrame("thought", {
			subject: "Working",
			description: ""
		}, turnMsgId, opts.sessionId);
		const toolMessages = yield* executeTools(state, opts);
		if (opts.signal?.aborted) {
			interrupted = true;
			break;
		}
		for (const tm of toolMessages) {
			const tcId = tm.tool_call_id;
			const output = typeof tm.content === "string" ? tm.content : String(tm.content ?? "");
			const existing = toolState.get(tcId);
			if (existing) {
				existing.status = output.startsWith("[Rejected]") || output.startsWith("[Error") ? "Error" : "Success";
				existing.result_display = output;
			}
		}
		for (const [tcId, item] of toolState) {
			const failed = item.status === "Error";
			yield buildFrame("tool_call", {
				call_id: tcId,
				name: item.name,
				status: failed ? "error" : "completed",
				...failed ? { error: typeof item.result_display === "string" ? item.result_display : "tool failed" } : { output: typeof item.result_display === "string" ? item.result_display : "" }
			}, turnMsgId, opts.sessionId);
		}
		state.messages = [...state.messages, ...toolMessages];
		persistCheckpoint(state.sessionId, state, { source: "tools" });
	}
	await finalizeTurn(state, opts);
	state.phase = "done";
	yield buildFrame("thought", {
		subject: "",
		description: ""
	}, turnMsgId, opts.sessionId);
	yield buildFrame("finish", {
		input_tokens: totalInputTokens,
		output_tokens: totalOutputTokens
	}, turnMsgId, opts.sessionId);
	if (interrupted) {
		try {
			const { stripDanglingToolCallTail } = await import("../core/message-filter.mjs");
			state.messages = stripDanglingToolCallTail(state.messages);
		} catch {}
		state.metadata = {
			...state.metadata,
			terminalReason: "aborted_streaming"
		};
		markTurnInterrupted(state.sessionId, "aborted");
		await persistCheckpoint(state.sessionId, state, { source: "interrupted" });
	} else {
		clearTurnMarkers(state.sessionId);
		state.metadata = {
			...state.metadata,
			needsCompaction: false,
			finalizedAt: Date.now(),
			terminalReason: "completed"
		};
		await persistCheckpoint(state.sessionId, state, { source: "finalize" });
	}
	return state;
}
//#endregion
export { contextTokens, reviewOutput, runTurn };
