import { getLuckyDir } from "../../config/defaults.mjs";
import { getSessionPersona, init_config, loadConfig } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import { getEffectiveModelConfig, getEffectiveProvider } from "../../services/providers/providers.mjs";
import { clearTurnMarkers, createSession, getSession } from "../../services/session/config.mjs";
import { extractText, getMsgType } from "../graph/types.mjs";
import "../../services/session/sessions.mjs";
import { applyMessagesReducer } from "./reducer.mjs";
import { getTransportForModel } from "../transports/index.mjs";
import { resolveModelId } from "../runtime/model-resolver.mjs";
import { resolveAppliedEffort } from "../runtime/effort.mjs";
import { createLLM } from "../factory/llm.mjs";
import { agentReady, getChatAgent } from "../factory/init.mjs";
import { abortSuspendedTurn } from "../query/suspended.mjs";
import { runTurn } from "../query/turn.mjs";
import { resumeTurn, streamTurn } from "../query/pipe.mjs";
import "../query/index.mjs";
import { buildSystemPrompt } from "../factory/prompt.mjs";
import { getAgentState } from "./state.mjs";
import { toTurnOptions } from "./turn-options.mjs";
import { inflight } from "./inflight.mjs";
import { canUseTool } from "./can-use-tool.mjs";
import { compactSession } from "./compact.mjs";
import { tapDshTurn } from "../../dsh/events.mjs";
import { HumanMessage } from "@langchain/core/messages";
import { join } from "path";
//#region src/agents/coordinator/engine.ts
/** QueryEngine — long-lived session-bound orchestrator (CC `QueryEngine`
*  parity). Holds the per-session LLM clients (via factory init), system
*  prompt builder, canUseTool hook, and the per-thread inflight gate.
*  `stream(state)` / `resume(sid, val)` / `sync(state)` are the public
*  verbs that replace the bare `streamTurn` / `resumeTurn` / `runTurnSync`
*  call sites inside `run.ts`. The legacy `invoke` wrapper stays as a
*  thin facade over `defaultEngine` so existing callers keep working. */
init_logger();
init_config();
const log = logger("engine");
var QueryEngine = class {
	id;
	system;
	_concurrency;
	constructor(opts = {}) {
		this.id = opts.id ?? "default";
		this.system = opts.system;
		this._concurrency = opts.concurrency;
	}
	/** Compose the per-turn system prompt. Plan mode injects its constraint
	*  + plan-file path through `buildSystemPrompt` (gated on `mode`); the tool
	*  layer already filters non-read-only tools, so the prompt states the rule
	*  and tells the model to write the plan to the file then call
	*  `exit_plan_mode`. */
	async composeSystemPrompt(sessionId, agentName, caller, compacted = false, cwd, mode) {
		const sid = sessionId;
		const personaId = getSessionPersona(sid) || "lucky";
		const callerBlock = this.system ? caller ? `${this.system}\n\n${caller}` : this.system : caller;
		return {
			prompt: await buildSystemPrompt(sid, personaId, callerBlock, agentName, compacted, cwd, mode),
			personaId
		};
	}
	/** Resolve the LoopContext for a session — ALWAYS built fresh from the live
	*  config + session (CC builds the LLM client per request; nothing cached).
	*  The real `sessionId` is threaded into `createLLM` so the session's stored
	*  effort resolves, and a global/session model + provider + effort switch
	*  takes effect on the very next turn — the init-time cached context is never
	*  reused on the hot path. Returns a `sig` capturing everything that affects
	*  the built client so the per-iteration `refreshCtx` can detect a change. */
	async resolveLoopContext(sessionId, signal) {
		const primary = loadConfig().defaults?.model?.primary || "";
		const modelId = await resolveModelId(sessionId, primary, getSession);
		const modelCfg = getEffectiveModelConfig(modelId);
		if (!modelCfg) {
			const fallback = getChatAgent();
			if (fallback) return {
				ctx: fallback,
				modelId: primary,
				sig: ""
			};
			throw new Error(`No model config for "${modelId}" — set defaults.model.primary in ${join(getLuckyDir(), "config.json")}`);
		}
		const ctxWindow = modelCfg.model.contextWindow ?? 64e3;
		const maxOut = modelCfg.model.maxTokens ?? 0;
		const transport = getTransportForModel(modelId);
		return {
			ctx: {
				llmStream: await createLLM(true, sessionId, signal, modelId),
				llmNostream: await createLLM(false, sessionId, signal, modelId),
				transport,
				contextWindow: ctxWindow,
				maxTokens: maxOut
			},
			modelId,
			sig: await this.loopSig(sessionId)
		};
	}
	/** Composite signature of everything that affects the built LLM client —
	*  model, resolved effort, provider api/baseUrl/apiKey, the effort opt-in
	*  flag and the maxTokens cap. `refreshCtx` compares this cheaply each
	*  iteration (no client construction) and only rebuilds on a change, so a
	*  mid-turn model/effort/provider switch swaps the active context at once
	*  (CC per-iteration resolution parity) without paying `createLLM` twice when
	*  nothing moved. */
	async loopSig(sessionId) {
		const primary = loadConfig().defaults?.model?.primary || "";
		const modelId = await resolveModelId(sessionId, primary, getSession);
		const info = getEffectiveModelConfig(modelId);
		if (!info) return `${modelId}|unresolved`;
		const provider = getEffectiveProvider(info.provider);
		const session = await getSession(sessionId).catch(() => null);
		const effort = resolveAppliedEffort(session?.config.effort) ?? "none";
		const keyTail = provider?.apiKey ? provider.apiKey.slice(-4) : "";
		return [
			modelId,
			effort,
			provider?.api ?? "",
			provider?.baseUrl ?? "",
			keyTail,
			info.model.effort === false ? "0" : "1",
			info.model.maxTokens ?? 0
		].join("|");
	}
	/** canUseTool hook (P2 placeholder → P3 real hooks/useCanUseTool). */
	async canUseTool(toolName, args, ctx) {
		return canUseTool(toolName, args, ctx);
	}
	/** Hydrate the conversation history and merge this turn's messages.
	*  Restart hot-recovery: transcript-tail inference is the PRIMARY signal
	*  (CC `detectTurnInterruption` parity) — a hard kill / crash may take the
	*  process down before either session.json marker is written, but the
	*  dangling tail is still visible in the persisted checkpoint. A stale
	*  `inFlightTurn` (previous turn killed/crashed) or `resumePending`
	*  (in-process abort) remains a secondary confirmation. On an interrupted
	*  turn the dangling tool tail is sanitized (Hermes `replay_cleanup.py`
	*  parity); on an unanswered prompt a recovery note is injected. */
	async hydrate(sessionId, personaId, systemMsg, human) {
		let existing = (await getAgentState(sessionId))?.values?.messages ?? [];
		try {
			const sess = await getSession(sessionId);
			const inFlight = sess?.config.inFlightTurn;
			const pending = sess?.config.resumePending;
			const { detectTurnInterruption, CONTINUATION_MESSAGE } = await import("../core/interruption.mjs");
			const inferred = detectTurnInterruption(existing);
			if (inferred.kind === "interrupted_turn" || !!inFlight || !!pending) {
				const { stripDanglingToolCallTail } = await import("../core/message-filter.mjs");
				existing = stripDanglingToolCallTail(existing);
				existing = [...existing, new HumanMessage({ content: CONTINUATION_MESSAGE })];
				clearTurnMarkers(sessionId);
			} else if (inferred.kind === "interrupted_prompt") clearTurnMarkers(sessionId);
		} catch {}
		return {
			sessionId,
			personaId,
			messages: applyMessagesReducer(existing, systemMsg ? [systemMsg, human] : [human])
		};
	}
	/** Continue-generation hydrate: refresh the system prompt (id-stable replace
	*  via the reducer) WITHOUT appending a new HumanMessage, so the loop
	*  re-enters with the existing checkpoint state - whose last message is the
	*  assistant to extend. `repairMessageSequence` merges consecutive AI
	*  messages on the next read, so the continuation reads as one reply. */
	async hydrateForContinue(sessionId, personaId, systemMsg) {
		const existing = (await getAgentState(sessionId))?.values?.messages ?? [];
		return {
			sessionId,
			personaId,
			messages: applyMessagesReducer(existing, systemMsg ? [systemMsg] : [])
		};
	}
	/** Stream a turn (CC `queryLoop().stream()` parity). Returns an UNCONSUMED
	*  async generator; caller drives iteration. `inflight` cleanup is
	*  attached to the returned wrapper, not the synchronous call path. */
	async stream(state, sessionId, unattended, options = {}) {
		await createSession(sessionId);
		abortSuspendedTurn(sessionId);
		const reentrant = options.reentrant ?? false;
		const acquired = reentrant ? null : await inflight.acquireRun(sessionId, {
			callerSignal: options.signal,
			gentle: options.gentle
		});
		const signal = acquired?.signal ?? options.signal ?? new AbortController().signal;
		const { ctx: loopCtx, modelId, sig } = await this.resolveLoopContext(sessionId, signal);
		const turnOpts = {
			...toTurnOptions(sessionId, unattended, {
				...options,
				signal
			}, true, modelId),
			modelSig: sig,
			refreshCtx: async (currentSig) => {
				if (await this.loopSig(sessionId) === currentSig) return null;
				return this.resolveLoopContext(sessionId, signal);
			}
		};
		const gen = streamTurn(loopCtx, state, turnOpts);
		if (reentrant) return gen;
		return (async function* () {
			try {
				yield* gen;
			} finally {
				acquired?.finish();
			}
		})();
	}
	/** Non-streaming turn: drain the loop to completion (or the first park, which
	*  surfaces as `[Interrupted: …]` — matches the graph path's isInterrupted). */
	async sync(state, sessionId, unattended, options = {}) {
		await createSession(sessionId);
		abortSuspendedTurn(sessionId);
		const acquired = options.reentrant ?? false ? null : await inflight.acquireRun(sessionId, {
			callerSignal: options.signal,
			gentle: options.gentle
		});
		const signal = acquired?.signal ?? options.signal ?? new AbortController().signal;
		const inline = options.inlineParks ?? false;
		const { ctx: loopCtx, modelId, sig } = await this.resolveLoopContext(sessionId, signal);
		const refreshCtx = async (currentSig) => {
			if (await this.loopSig(sessionId) === currentSig) return null;
			return this.resolveLoopContext(sessionId, signal);
		};
		const gen = inline ? streamTurn(loopCtx, state, {
			...toTurnOptions(sessionId, unattended, {
				...options,
				signal,
				inlineParks: true
			}, false, modelId),
			modelSig: sig,
			refreshCtx
		}) : tapDshTurn(runTurn(loopCtx, state, {
			...toTurnOptions(sessionId, unattended, {
				...options,
				signal
			}, false, modelId),
			modelSig: sig,
			refreshCtx
		}), sessionId);
		try {
			let result;
			while (true) {
				const { value, done } = await gen.next();
				if (done) {
					result = value;
					break;
				}
				if (!inline && value && value.__park) {
					value.resolve(void 0);
					return "[Interrupted: approval required — use streaming mode]";
				}
				if (options.onChunk && value && typeof value !== "string") options.onChunk(value);
			}
			const lastAi = [...result?.messages ?? []].reverse().find((m) => getMsgType(m) === "ai");
			const errors = result?.errors?.length ? `\n[Errors: ${result.errors.map((e) => `${e.node}: ${e.message}`).join("; ")}]` : "";
			return (extractText(lastAi?.content || "") || "No response") + errors;
		} finally {
			acquired?.finish();
		}
	}
	/** Resume a parked turn (CC `queryLoop().resume()` parity). An inline park
	*  (subagent / cron / task / background) is resolved by the driver that owns
	*  its generator — there is no resumed stream to consume, so this returns a
	*  marker string the caller treats as "verdict delivered". */
	async resume(sessionId, options) {
		await agentReady();
		const r = options.resume;
		const unattended = options.unattended ?? false;
		log.info({
			sessionId,
			behavior: r.behavior,
			unattended
		}, "Resuming after interrupt");
		const resumed = resumeTurn(sessionId, r, {
			signal: options.signal,
			onChunk: options.onChunk
		});
		if (resumed === "inline") {
			if (options.streaming) return resumeError("This approval is owned by its driver (subagent/cron/task) — it cannot be resumed over /chat.");
			return "[resumed]";
		}
		if (!resumed) {
			if (options.streaming) return resumeError("No paused turn to resume — the interrupt expired (server restart or a new turn started).");
			return "[Interrupted: no suspended turn — stale resume]";
		}
		const acquired = await inflight.acquireRun(sessionId, { callerSignal: options.signal });
		const guarded = (async function* () {
			try {
				yield* resumed;
			} finally {
				acquired.finish();
			}
		})();
		if (options.streaming) return guarded;
		let result;
		while (true) {
			const { value, done } = await guarded.next();
			if (done) {
				result = value;
				break;
			}
			if (options.onChunk && typeof value !== "string") options.onChunk(value);
		}
		if (!result) return "[Interrupted: approval required — use streaming mode]";
		const lastAi = [...result.messages ?? []].reverse().find((m) => getMsgType(m) === "ai");
		return extractText(lastAi?.content || "") || "Done";
	}
	/** One-shot compact (CC parity — exposed at `engine.compact()` so future
	*  callers don't need to know about coordinator/compact.ts). */
	async compact(sessionId) {
		await agentReady();
		await compactSession(sessionId);
	}
};
/** Stale-resume error as a stream. The /chat route consumes whatever
*  invoke() returns via `for await`, so a bare marker string would iterate
*  per-character and emit garbage SSE the renderer silently drops — always
*  yield a typed error chunk instead. */
function resumeError(message) {
	return (async function* () {
		yield {
			type: "error",
			data: { message },
			msg_id: "",
			conversation_id: ""
		};
	})();
}
/** Process-wide default engine. Subagent / cron / task paths may spin up
*  their own `new QueryEngine({ id })` for isolation; the home chat route
*  uses this singleton. */
let _defaultEngine = null;
function getDefaultEngine() {
	if (!_defaultEngine) _defaultEngine = new QueryEngine({ id: "default" });
	return _defaultEngine;
}
/** Construct the engine after init — verifies a provider is configured so
*  the renderer can surface the user-fixable error verbatim. */
async function ensureEngine() {
	await agentReady();
	if (!getChatAgent()) {
		const cfg = loadConfig();
		if (!getEffectiveModelConfig(cfg.defaults?.model?.primary || "")) throw new Error(`No LLM provider configured — add one to ${join(getLuckyDir(), "providers.json")} (see schema in src/config/schemas.ts) and set defaults.model.primary in ${join(getLuckyDir(), "config.json")}`);
		throw new Error("Agent init failed — check model config");
	}
	return getDefaultEngine();
}
//#endregion
export { QueryEngine, ensureEngine, getDefaultEngine };
