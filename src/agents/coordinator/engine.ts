/** QueryEngine — long-lived session-bound orchestrator (CC `QueryEngine`
 *  parity). Holds the per-session LLM clients (via factory init), system
 *  prompt builder, canUseTool hook, and the per-thread inflight gate.
 *  `stream(state)` / `resume(sid, val)` / `sync(state)` are the public
 *  verbs that replace the bare `streamTurn` / `resumeTurn` / `runTurnSync`
 *  call sites inside `run.ts`. The legacy `invoke` wrapper stays as a
 *  thin facade over `defaultEngine` so existing callers keep working. */
import { join } from 'path';
import { HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages';
import { getTransportForModel } from '../transports/index.js';
import { extractText, getMsgType } from '../graph/types.js';
import { abortSuspendedTurn, resumeTurn, runTurn, streamTurn, type LoopContext } from '../query/index.js';
import { agentReady, getChatAgent } from '../factory/init.js';
import { createLLM } from '../factory/llm.js';
import { resolveModelId } from '../runtime/model-resolver.js';
import { resolveAppliedEffort } from '../runtime/effort.js';
import { buildSystemPrompt } from '../factory/prompt.js';
import type { AgentStateType } from '../core/state.js';
import { applyMessagesReducer } from './reducer.js';
import { getAgentState } from './state.js';
import { toTurnOptions } from './turn-options.js';
import { inflight } from './inflight.js';
import { canUseTool, type CanUseToolCtx, type CanUseToolDecision } from './can-use-tool.js';
import { compactSession } from './compact.js';
import type { InvokeOptions, StreamChunk } from './types.js';
import { createSession, getSession, clearTurnMarkers } from '@/services/session/sessions.js';
import { getEffectiveModelConfig, getEffectiveProvider } from '@/services/providers/providers.js';
import logger from '@/utils/logger.js';
import { getLuckyDir, loadConfig, getSessionPersona } from '@/config/index.js';
import { tapDshTurn } from '@/dsh/events.js';

const log = logger('engine');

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
    this.id = opts.id ?? 'default';
    this.system = opts.system;
    this._concurrency = opts.concurrency;
  }

  /** Compose the per-turn system prompt. Plan mode injects its constraint
   *  + plan-file path through `buildSystemPrompt` (gated on `mode`); the tool
   *  layer already filters non-read-only tools, so the prompt states the rule
   *  and tells the model to write the plan to the file then call
   *  `exit_plan_mode`. */
  async composeSystemPrompt(
    sessionId: string,
    agentName?: string,
    caller?: string,
    compacted = false,
    cwd?: string,
    mode?: string
  ): Promise<{ prompt: string; personaId: string }> {
    const sid = sessionId;
    const personaId = getSessionPersona(sid) || 'lucky';
    const callerBlock = this.system ? (caller ? `${this.system}\n\n${caller}` : this.system) : caller;
    const prompt = await buildSystemPrompt(sid, personaId, callerBlock, agentName, compacted, cwd, mode);
    return { prompt, personaId };
  }

  /** Resolve the LoopContext for a session — ALWAYS built fresh from the live
   *  config + session (CC builds the LLM client per request; nothing cached).
   *  The real `sessionId` is threaded into `createLLM` so the session's stored
   *  effort resolves, and a global/session model + provider + effort switch
   *  takes effect on the very next turn — the init-time cached context is never
   *  reused on the hot path. Returns a `sig` capturing everything that affects
   *  the built client so the per-iteration `refreshCtx` can detect a change. */
  private async resolveLoopContext(
    sessionId: string,
    signal?: AbortSignal
  ): Promise<{ ctx: LoopContext; modelId: string; sig: string }> {
    const config = loadConfig();
    const primary = config.defaults?.model?.primary || '';
    const modelId = await resolveModelId(sessionId, primary, getSession);
    const modelCfg = getEffectiveModelConfig(modelId);
    if (!modelCfg) {
      // Provider/model removed mid-flight — fall back to the init-time context
      // if one exists so a transient misconfig doesn't hard-crash mid-turn.
      const fallback = getChatAgent();
      if (fallback) return { ctx: fallback, modelId: primary, sig: '' };
      throw new Error(
        `No model config for "${modelId}" — set defaults.model.primary in ${join(getLuckyDir(), 'config.json')}`
      );
    }
    const ctxWindow = modelCfg.model.contextWindow ?? 64000;
    const maxOut = modelCfg.model.maxTokens ?? 0;
    const transport = getTransportForModel(modelId);
    const llmStream = await createLLM(true, sessionId, signal, modelId);
    const llmNostream = await createLLM(false, sessionId, signal, modelId);
    return {
      ctx: { llmStream, llmNostream, transport, contextWindow: ctxWindow, maxTokens: maxOut },
      modelId,
      sig: await this.loopSig(sessionId),
    };
  }

  /** Composite signature of everything that affects the built LLM client —
   *  model, resolved effort, provider api/baseUrl/apiKey, the effort opt-in
   *  flag and the maxTokens cap. `refreshCtx` compares this cheaply each
   *  iteration (no client construction) and only rebuilds on a change, so a
   *  mid-turn model/effort/provider switch swaps the active context at once
   *  (CC per-iteration resolution parity) without paying `createLLM` twice when
   *  nothing moved. */
  private async loopSig(sessionId: string): Promise<string> {
    const config = loadConfig();
    const primary = config.defaults?.model?.primary || '';
    const modelId = await resolveModelId(sessionId, primary, getSession);
    const info = getEffectiveModelConfig(modelId);
    if (!info) return `${modelId}|unresolved`;
    const provider = getEffectiveProvider(info.provider);
    const session = await getSession(sessionId).catch(() => null);
    const effort = resolveAppliedEffort(session?.config.effort) ?? 'none';
    const keyTail = provider?.apiKey ? provider.apiKey.slice(-4) : '';
    return [
      modelId,
      effort,
      provider?.api ?? '',
      provider?.baseUrl ?? '',
      keyTail,
      info.model.effort === false ? '0' : '1',
      info.model.maxTokens ?? 0,
    ].join('|');
  }

  /** canUseTool hook (P2 placeholder → P3 real hooks/useCanUseTool). */
  async canUseTool(toolName: string, args: Record<string, unknown>, ctx: CanUseToolCtx): Promise<CanUseToolDecision> {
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
  async hydrate(
    sessionId: string,
    personaId: string,
    systemMsg: SystemMessage | null,
    human: HumanMessage
  ): Promise<AgentStateType> {
    let existing = ((await getAgentState(sessionId))?.values?.messages ?? []) as BaseMessage[];
    try {
      const sess = await getSession(sessionId);
      const inFlight = sess?.config.inFlightTurn;
      const pending = sess?.config.resumePending;
      // Detect the interrupted tail from the transcript itself, then
      // OR in the marker signal (markers confirm an in-process abort).
      const { detectTurnInterruption, CONTINUATION_MESSAGE } = await import('../core/interruption.js');
      const inferred = detectTurnInterruption(existing);
      const interruptedTurn = inferred.kind === 'interrupted_turn' || !!inFlight || !!pending;
      if (interruptedTurn) {
        // Hermes `sanitize_replay_history` parity: a trailing tool call that
        // never produced a result is recovered (side-effecting → UNKNOWN tool
        // result, read-only → dropped) so the model inspects state instead of
        // re-executing the interrupted call blind.
        const { stripDanglingToolCallTail } = await import('../core/message-filter.js');
        existing = stripDanglingToolCallTail(existing);
        // CC `conversationRecovery.ts:210-219`: transform an interrupted_turn
        // into an interrupted_prompt by appending the verbatim continuation
        // message so the model resumes the pending work.
        existing = [...existing, new HumanMessage({ content: CONTINUATION_MESSAGE })];
        void clearTurnMarkers(sessionId);
      } else if (inferred.kind === 'interrupted_prompt') {
        // CC: the persisted tail is an unanswered plain-text prompt — no
        // annotation needed, the prompt itself drives the model.
        void clearTurnMarkers(sessionId);
      }
    } catch {
      /* session cold / marker read failed — proceed without recovery */
    }
    return {
      sessionId,
      personaId,
      messages: applyMessagesReducer(existing, systemMsg ? [systemMsg, human] : [human]),
    } as AgentStateType;
  }

  /** Continue-generation hydrate: refresh the system prompt (id-stable replace
   *  via the reducer) WITHOUT appending a new HumanMessage, so the loop
   *  re-enters with the existing checkpoint state - whose last message is the
   *  assistant to extend. `repairMessageSequence` merges consecutive AI
   *  messages on the next read, so the continuation reads as one reply. */
  async hydrateForContinue(
    sessionId: string,
    personaId: string,
    systemMsg: SystemMessage | null
  ): Promise<AgentStateType> {
    const existing = ((await getAgentState(sessionId))?.values?.messages ?? []) as BaseMessage[];
    return {
      sessionId,
      personaId,
      messages: applyMessagesReducer(existing, systemMsg ? [systemMsg] : []),
    } as AgentStateType;
  }

  /** Stream a turn (CC `queryLoop().stream()` parity). Returns an UNCONSUMED
   *  async generator; caller drives iteration. `inflight` cleanup is
   *  attached to the returned wrapper, not the synchronous call path. */
  async stream(
    state: AgentStateType,
    sessionId: string,
    unattended: boolean,
    options: InvokeOptions = {} as InvokeOptions
  ): Promise<AsyncGenerator<StreamChunk>> {
    await createSession(sessionId);
    abortSuspendedTurn(sessionId);
    const reentrant = options.reentrant ?? false;
    const acquired = reentrant
      ? null
      : await inflight.acquireRun(sessionId, { callerSignal: options.signal, gentle: options.gentle });
    const signal = acquired?.signal ?? options.signal ?? new AbortController().signal;

    const { ctx: loopCtx, modelId, sig } = await this.resolveLoopContext(sessionId, signal);
    const turnOpts = {
      ...toTurnOptions(sessionId, unattended, { ...options, signal }, true, modelId),
      modelSig: sig,
      // CC per-iteration resolution parity: re-resolve the loop signature each
      // iteration; if the config changed the model/effort/provider mid-turn,
      // rebuild + swap the active context immediately.
      refreshCtx: async (currentSig: string) => {
        const liveSig = await this.loopSig(sessionId);
        if (liveSig === currentSig) return null;
        return this.resolveLoopContext(sessionId, signal);
      },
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
  async sync(
    state: AgentStateType,
    sessionId: string,
    unattended: boolean,
    options: InvokeOptions = {} as InvokeOptions
  ): Promise<string> {
    await createSession(sessionId);
    abortSuspendedTurn(sessionId);
    const reentrant = options.reentrant ?? false;
    const acquired = reentrant
      ? null
      : await inflight.acquireRun(sessionId, { callerSignal: options.signal, gentle: options.gentle });
    const signal = acquired?.signal ?? options.signal ?? new AbortController().signal;

    // Sync (non-streaming) turns handle parks inline ONLY when the caller
    // opts in (`inlineParks`, set by cron/task/continuation): the approval is
    // surfaced via `approval:pending` (TUI bus / live2d WS) and the turn waits
    // for the user's decision, then continues in place (CC approval bubbling).
    // Otherwise a park resolves to undefined and returns the "[Interrupted…]"
    // string — a headless CLI has no UI to answer it, so it must not block.
    const inline = options.inlineParks ?? false;
    const { ctx: loopCtx, modelId, sig } = await this.resolveLoopContext(sessionId, signal);
    const refreshCtx = async (currentSig: string) => {
      const liveSig = await this.loopSig(sessionId);
      if (liveSig === currentSig) return null;
      return this.resolveLoopContext(sessionId, signal);
    };
    const gen = inline
      ? streamTurn(loopCtx, state, {
          ...toTurnOptions(sessionId, unattended, { ...options, signal, inlineParks: true }, false, modelId),
          modelSig: sig,
          refreshCtx,
        })
      : tapDshTurn(
          runTurn(loopCtx, state, {
            ...toTurnOptions(sessionId, unattended, { ...options, signal }, false, modelId),
            modelSig: sig,
            refreshCtx,
          }),
          sessionId
        );
    try {
      let result: AgentStateType | undefined;
      while (true) {
        const { value, done } = await gen.next();
        if (done) {
          result = value;
          break;
        }
        if (!inline && value && (value as any).__park) {
          (value as any).resolve(undefined);
          return '[Interrupted: approval required — use streaming mode]';
        }
        if (options.onChunk && value && typeof value !== 'string') options.onChunk(value as StreamChunk);
      }
      const lastAi = [...(result?.messages ?? [])].reverse().find((m: any) => getMsgType(m) === 'ai');
      const errors = result?.errors?.length
        ? `\n[Errors: ${result.errors.map((e: any) => `${e.node}: ${e.message}`).join('; ')}]`
        : '';
      return (extractText(lastAi?.content || '') || 'No response') + errors;
    } finally {
      acquired?.finish();
    }
  }

  /** Resume a parked turn (CC `queryLoop().resume()` parity). An inline park
   *  (subagent / cron / task / background) is resolved by the driver that owns
   *  its generator — there is no resumed stream to consume, so this returns a
   *  marker string the caller treats as "verdict delivered". */
  async resume(sessionId: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
    await agentReady();
    const r = options.resume!;
    const unattended = options.unattended ?? false;
    log.info({ sessionId, behavior: r.behavior, unattended }, 'Resuming after interrupt');
    const resumed = resumeTurn(sessionId, r as any, { signal: options.signal, onChunk: options.onChunk });
    if (resumed === 'inline') {
      // The park is owned by an inline driver (subagent / cron / task /
      // background) — no resumable stream exists on this route. A bare
      // marker string would leak through the route's `for await` as
      // per-character SSE garbage the renderer silently drops.
      if (options.streaming)
        {return resumeError(
          'This approval is owned by its driver (subagent/cron/task) — it cannot be resumed over /chat.'
        );}
      return '[resumed]';
    }
    if (!resumed) {
      // Stale: server restart (the registry is in-memory) or a new turn
      // superseded the park. CC parity: surface an error, never silence.
      if (options.streaming)
        {return resumeError('No paused turn to resume — the interrupt expired (server restart or a new turn started).');}
      return '[Interrupted: no suspended turn — stale resume]';
    }
    // Re-acquire the per-session inflight run slot for the resumed generator.
    // The original engine.stream() released it the moment the interrupt ended
    // that SSE response (its `finally` ran), so a resumed turn currently holds
    // NO gate entry. Without re-acquiring, a new chat message submitted while
    // the resumed turn is still executing would acquire the slot fresh and run
    // CONCURRENTLY with the resumed generator — both writing the same session
    // checkpoint, corrupting it and wedging the session until restart.
    const acquired = await inflight.acquireRun(sessionId, { callerSignal: options.signal });
    const guarded: AsyncGenerator<StreamChunk> = (async function* () {
      try {
        yield* resumed;
      } finally {
        acquired.finish();
      }
    })();
    if (options.streaming) return guarded;
    let result: AgentStateType | undefined;
    while (true) {
      const { value, done } = await guarded.next();
      if (done) {
        result = value;
        break;
      }
      if (options.onChunk && typeof value !== 'string') options.onChunk(value as StreamChunk);
    }
    if (!result) return '[Interrupted: approval required — use streaming mode]';
    const lastAi = [...(result.messages ?? [])].reverse().find((m: any) => getMsgType(m) === 'ai');
    return extractText(lastAi?.content || '') || 'Done';
  }

  /** One-shot compact (CC parity — exposed at `engine.compact()` so future
   *  callers don't need to know about coordinator/compact.ts). */
  async compact(sessionId: string): Promise<void> {
    await agentReady();
    await compactSession(sessionId);
  }
}

/** Stale-resume error as a stream. The /chat route consumes whatever
 *  invoke() returns via `for await`, so a bare marker string would iterate
 *  per-character and emit garbage SSE the renderer silently drops — always
 *  yield a typed error chunk instead. */
function resumeError(message: string): AsyncGenerator<StreamChunk> {
  return (async function* () {
    yield { type: 'error', data: { message }, msg_id: '', conversation_id: '' } as StreamChunk;
  })();
}

/** Process-wide default engine. Subagent / cron / task paths may spin up
 *  their own `new QueryEngine({ id })` for isolation; the home chat route
 *  uses this singleton. */
let _defaultEngine: QueryEngine | null = null;
export function getDefaultEngine(): QueryEngine {
  if (!_defaultEngine) _defaultEngine = new QueryEngine({ id: 'default' });
  return _defaultEngine;
}

/** Construct the engine after init — verifies a provider is configured so
 *  the renderer can surface the user-fixable error verbatim. */
export async function ensureEngine(): Promise<QueryEngine> {
  await agentReady();
  if (!getChatAgent()) {
    const cfg = loadConfig();
    if (!getEffectiveModelConfig(cfg.defaults?.model?.primary || '')) {
      throw new Error(
        `No LLM provider configured — add one to ${join(getLuckyDir(), 'providers.json')} (see schema in src/config/schemas.ts) and set defaults.model.primary in ${join(getLuckyDir(), 'config.json')}`
      );
    }
    throw new Error('Agent init failed — check model config');
  }
  return getDefaultEngine();
}

void (null as unknown as LoopContext);
