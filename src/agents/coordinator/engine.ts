/** QueryEngine — long-lived session-bound orchestrator (CC `QueryEngine`
 *  parity). Holds the per-session LLM clients (via factory init), system
 *  prompt builder, canUseTool hook, and the per-thread inflight gate.
 *  `stream(state)` / `resume(sid, val)` / `sync(state)` are the public
 *  verbs that replace the bare `streamTurn` / `resumeTurn` / `runTurnSync`
 *  call sites inside `run.ts`. The legacy `invoke` wrapper stays as a
 *  thin facade over `defaultEngine` so existing callers keep working. */
import { HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import { join } from "path";
import logger from "@/utils/logger.js";
import { getLuckyDir, loadConfig, getSessionPersona } from "@/config/index.js";
import { getEffectiveModelConfig } from "@/services/providers/providers.js";
import { createSession } from "@/services/session/sessions.js";
import { extractText, getMsgType } from "../graph/types.js";
import { abortSuspendedTurn, resumeTurn, runTurn, streamTurn, type LoopContext } from "../query/index.js";
import { agentReady, getChatAgent } from "../factory/init.js";
import { buildSystemPrompt } from "../factory/prompt.js";
import { applyMessagesReducer } from "./reducer.js";
import { getAgentState } from "./state.js";
import { toTurnOptions } from "./turn-options.js";
import { inflight } from "./inflight.js";
import { canUseTool, type CanUseToolCtx, type CanUseToolDecision } from "./can-use-tool.js";
import { compactSession, maybeGatewayCompress } from "./compact.js";
import type { AgentStateType } from "../core/state.js";
import type { InvokeOptions, StreamChunk } from "./types.js";

const log = logger("engine");

export interface QueryEngineOptions {
  /** Stable id for this engine. The default singleton uses "default"; the
   *  per-session engines (cron / task / subagent worktree) use their own. */
  id?: string;
  /** Pre-built system prompt override. When absent the engine composes one
   *  per turn via `buildSystemPrompt`. */
  system?: string;
  /** Hard cap on concurrent turns per session (delegates to inflight). */
  concurrency?: number;
}

export class QueryEngine {
  readonly id: string;
  readonly system: string | undefined;
  private readonly _concurrency: number | undefined;

  constructor(opts: QueryEngineOptions = {}) {
    this.id = opts.id ?? "default";
    this.system = opts.system;
    this._concurrency = opts.concurrency;
  }

  /** Compose the per-turn system prompt. PLAN MODE injects its constraint
   *  through the caller slot; bindTools already filters non-read-only tools,
   *  so the prompt only states the rule and asks for the plan as text. */
  async composeSystemPrompt(sessionId: string, agentName?: string, caller?: string): Promise<{ prompt: string; personaId: string }> {
    const sid = sessionId;
    const personaId = getSessionPersona(sid) || "lucky";
    const planMode = caller?.includes("PLAN MODE") ? "" : "";
    void planMode;
    const callerBlock = this.system ? (caller ? `${this.system}\n\n${caller}` : this.system) : caller;
    const prompt = await buildSystemPrompt(sid, personaId, callerBlock, agentName);
    return { prompt, personaId };
  }

  /** canUseTool hook (P2 placeholder → P3 real hooks/useCanUseTool). */
  async canUseTool(toolName: string, args: Record<string, unknown>, ctx: CanUseToolCtx): Promise<CanUseToolDecision> {
    return canUseTool(toolName, args, ctx);
  }

  /** Hydrate the conversation history and merge this turn's messages. */
  async hydrate(sessionId: string, personaId: string, systemMsg: SystemMessage | null, human: HumanMessage): Promise<AgentStateType> {
    const existing = ((await getAgentState(sessionId))?.values?.messages ?? []) as BaseMessage[];
    return {
      sessionId,
      personaId,
      messages: applyMessagesReducer(existing, systemMsg ? [systemMsg, human] : [human]),
    } as AgentStateType;
  }

  /** Stream a turn (CC `queryLoop().stream()` parity). Returns an UNCONSUMED
   *  async generator; caller drives iteration. `inflight` cleanup is
   *  attached to the returned wrapper, not the synchronous call path. */
  async stream(state: AgentStateType, sessionId: string, unattended: boolean, options: InvokeOptions = {} as InvokeOptions): Promise<AsyncGenerator<StreamChunk>> {
    await createSession(sessionId);
    abortSuspendedTurn(sessionId);
    const reentrant = options.reentrant ?? false;
    const acquired = reentrant ? null : await inflight.acquireRun(sessionId, { callerSignal: options.signal, gentle: options.gentle });
    const signal = acquired?.signal ?? options.signal ?? new AbortController().signal;
    try { await maybeGatewayCompress(sessionId); } catch (e) { log.warn({ sessionId, err: (e as Error).message }, "gateway compress failed — proceeding without"); }

    try {
      const { fireTurnStart } = await import("@/services/providers/memory/hooks.js");
      const query = options.agentName ? "" : "";
      void fireTurnStart({ sessionId }, query);
    } catch {}

    const loopCtx = getChatAgent();
    const gen = streamTurn(loopCtx!, state, toTurnOptions(sessionId, unattended, { ...options, signal }, true));
    if (reentrant) return gen;
    return (async function* () {
      try { yield* gen; }
      finally { acquired?.finish(); }
    })();
  }

  /** Non-streaming turn: drain the loop to completion (or the first park, which
   *  surfaces as `[Interrupted: …]` — matches the graph path's isInterrupted). */
  async sync(state: AgentStateType, sessionId: string, unattended: boolean, options: InvokeOptions = {} as InvokeOptions): Promise<string> {
    await createSession(sessionId);
    abortSuspendedTurn(sessionId);
    const reentrant = options.reentrant ?? false;
    const acquired = reentrant ? null : await inflight.acquireRun(sessionId, { callerSignal: options.signal, gentle: options.gentle });
    const signal = acquired?.signal ?? options.signal ?? new AbortController().signal;
    try { await maybeGatewayCompress(sessionId); } catch {}

    const loopCtx = getChatAgent();
    const gen = runTurn(loopCtx!, state, toTurnOptions(sessionId, unattended, { ...options, signal }, false));
    try {
      let result: AgentStateType | undefined;
      while (true) {
        const { value, done } = await gen.next();
        if (done) { result = value; break; }
        if (value && (value as any).__park) { (value as any).resolve(undefined); return "[Interrupted: approval required — use streaming mode]"; }
        if (options.onChunk && value && typeof value !== "string") options.onChunk(value as StreamChunk);
      }
      const lastAi = [...(result?.messages ?? [])].reverse().find((m: any) => getMsgType(m) === "ai");
      const errors = result?.errors?.length ? `\n[Errors: ${result.errors.map((e: any) => `${e.node}: ${e.message}`).join("; ")}]` : "";
      return (extractText(lastAi?.content || "") || "No response") + errors;
    } finally {
      acquired?.finish();
    }
  }

  /** Resume a parked turn (CC `queryLoop().resume()` parity). */
  async resume(sessionId: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
    await agentReady();
    const r = options.resume!;
    const unattended = options.unattended ?? false;
    log.info({ sessionId, behavior: r.behavior, unattended }, "Resuming after interrupt");
    if (options.streaming) {
      const gen = resumeTurn(sessionId, r as any, { signal: options.signal, onChunk: options.onChunk });
      return gen ?? "[Interrupted: no suspended turn — stale resume]";
    }
    const gen = resumeTurn(sessionId, r as any, { signal: options.signal });
    if (!gen) return "[Interrupted: no suspended turn — stale resume]";
    let result: AgentStateType | undefined;
    while (true) {
      const { value, done } = await gen.next();
      if (done) { result = value; break; }
      if (options.onChunk && typeof value !== "string") options.onChunk(value as StreamChunk);
    }
    if (!result) return "[Interrupted: approval required — use streaming mode]";
    const lastAi = [...(result.messages ?? [])].reverse().find((m: any) => getMsgType(m) === "ai");
    return extractText(lastAi?.content || "") || "Done";
  }

  /** One-shot compact (CC parity — exposed at `engine.compact()` so future
   *  callers don't need to know about coordinator/compact.ts). */
  async compact(sessionId: string): Promise<void> {
    await agentReady();
    try { await maybeGatewayCompress(sessionId); } catch {}
    await compactSession(sessionId);
  }
}

/** Process-wide default engine. Subagent / cron / task paths may spin up
 *  their own `new QueryEngine({ id })` for isolation; the home chat route
 *  uses this singleton. */
let _defaultEngine: QueryEngine | null = null;
export function getDefaultEngine(): QueryEngine {
  if (!_defaultEngine) _defaultEngine = new QueryEngine({ id: "default" });
  return _defaultEngine;
}

/** Construct the engine after init — verifies a provider is configured so
 *  the renderer can surface the user-fixable error verbatim. */
export async function ensureEngine(): Promise<QueryEngine> {
  await agentReady();
  if (!getChatAgent()) {
    const cfg = loadConfig();
    if (!getEffectiveModelConfig(cfg.defaults?.model?.primary || "")) {
      throw new Error(`No LLM provider configured — add one to ${join(getLuckyDir(), "providers.json")} (see schema in src/config/schemas.ts) and set defaults.model.primary in ${join(getLuckyDir(), "config.json")}`);
    }
    throw new Error("Agent init failed — check model config");
  }
  return getDefaultEngine();
}

void (null as unknown as LoopContext);