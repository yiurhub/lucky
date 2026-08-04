/** Turn dispatch — legacy thin facade over `QueryEngine`. Existing call
 *  sites (api routes / TUI / subagent tool) keep importing `invoke` /
 *  `runMessage` / `runResume` from `@/agents/index.js`; new code should
 *  use `createQueryEngine` + `engine.stream/resume/sync` directly. */
import { HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import logger from "@/utils/logger.js";
import { loadConfig, getSessionPersona } from "@/config/index.js";
import { getEffectiveModelConfig } from "@/services/providers/providers.js";
import { extractText, getMsgType } from "../graph/types.js";
import { applyMessagesReducer } from "./reducer.js";
import { persistCheckpoint } from "../checkpoint/index.js";
import { agentReady, getChatAgent } from "../factory/init.js";
import type { AgentStateType } from "../core/state.js";
import type { InvokeOptions, StreamChunk } from "./types.js";
import { ensureEngine } from "./engine.js";
import { fireSyncTurn, fireQueuePrefetch } from "@/services/providers/memory/hooks.js";
import { loadFullMessages, getSessionCwd } from "@/services/session/sessions.js";
import { runPipeline } from "@/services/skills/skill-learner.js";
import { getEffectiveModelConfig as _model } from "@/services/providers/providers.js";
import { isAcpTurn, runAcpTurn } from "@/agents/acp/turn.js";

const log = logger("agent");

/** Public API entry — awaits init, dispatches to resume (if `options.resume`)
 *  or a fresh turn. Throws if no provider is configured. */
export async function invoke(message: string, options: InvokeOptions & { streaming: true }): Promise<AsyncGenerator<StreamChunk>>;
export async function invoke(message: string, options: InvokeOptions & { streaming?: false }): Promise<string>;
export async function invoke(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>>;
export async function invoke(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  // ACP/CLI-proxy branch: sessions owned by a `type:'acp'` agent are driven by
  // the CLI proxy runtime, NOT the LangChain pipeline. Branched BEFORE
  // ensureEngine() so an acp agent works even when no lucky model provider is
  // configured (the CLI supplies its own model). The ACP driver emits the same
  // StreamChunk union, so the /chat route is unchanged.
  if (await isAcpTurn(options.sessionId)) return runAcpTurn(message, options);
  const engine = await ensureEngine();
  if (options.resume) return engine.resume(options.sessionId, options);
  return runMessage(message, options);
}

/** Public legacy entry: prepare state + dispatch. Lives at module scope so
 *  callers can `import { runMessage }` from outside (cron / task scratch
 *  sessions). Internally delegates to QueryEngine.stream / .sync. */
export async function runMessage(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  const engine = await ensureEngine();
  const sid = options.sessionId;
  // Effective cwd: explicit option > session cwd > process cwd. Computed once
  // and forced back onto options so the system prompt and the tools
  // (TurnOptions.cwd → configurable.cwd) anchor to the same directory.
  const effectiveCwd = options.cwd ?? (await getSessionCwd(sid).catch(() => undefined)) ?? process.cwd();
  options.cwd = effectiveCwd;
  const personaId = getSessionPersona(sid) || "lucky";

  const planMode = options.mode === "plan"
    ? "You are in PLAN MODE. Only read-only tools are available; do NOT execute changes. Investigate, then output a concrete step-by-step plan as your response. The user will switch out of plan mode to execute it."
    : "";
  const caller = options.system ? `${planMode}\n\n${options.system}` : planMode;

  const userContent: any[] = options.content ?? (message ? [{ type: "text", text: message }] : []);
  if (userContent.length === 0) userContent.push({ type: "text", text: "[scheduled task — please execute the latest instructions]" });
  // CC parity: the runtime owns the message id. A client-supplied uuid is
  // honored verbatim when valid (SDKUserMessageSchema.uuid is optional),
  // otherwise the backend generates one — clients never need to supply it.
  const humanId = options.userMessageId ?? crypto.randomUUID();
  const human = new HumanMessage({ content: userContent, id: humanId, additional_kwargs: { createdAt: Date.now() } } as any);

  // CC file-history parity: capture every tracked file's current backup version
  // into a per-message snapshot before the model runs, so the UI/CLI/API can
  // rewind the tree to this message. Skipped on continue-generation (same user
  // message — no new snapshot). Best-effort: a snapshot failure never breaks a turn.
  try {
    if (!options.continue) {
      const { beginTurn } = await import("@/services/filesystem/filesystem.js");
      await beginTurn(sid, humanId);
    }
  } catch {}

  // Continue-generation: skip the new HumanMessage and re-enter the loop on
  // the existing checkpoint (last message = the assistant to extend). The
  // unused `human` above is discarded on this path.
  const state = options.continue
    ? await engine.hydrateForContinue(sid, personaId, null)
    : await engine.hydrate(sid, personaId, null, human);

  // Hermes compacted-note parity: after a compaction the next turn's system
  // prompt carries the "[Note: Some earlier conversation turns...]" suffix
  // (factory/prompt.ts COMPACTED_NOTE). Detected by summary-message presence
  // in the hydrated state — never double-appends, since the flag only
  // reflects the last compaction. Hydrated with a null system message, so
  // the prompt lands id-stable: replace in place when `__system_prompt__`
  // exists, prepend on a fresh session (the reducer would append instead).
  const hasCompactionSummary = (state.messages ?? []).some(
    (m: any) => m?.id === "__compaction_summary__" || m?.additional_kwargs?.kind === "compaction_summary");
  const { prompt } = await engine.composeSystemPrompt(sid, options.agentName, caller, hasCompactionSummary, effectiveCwd);
  const systemMsg = prompt ? new SystemMessage({ content: prompt, id: "__system_prompt__" }) : null;
  if (systemMsg) {
    const hasSystem = (state.messages ?? []).some((m: any) => m?.id === "__system_prompt__");
    state.messages = hasSystem
      ? applyMessagesReducer(state.messages, [systemMsg])
      : [systemMsg, ...state.messages];
  }
  log.info({ sid, promptLen: prompt.length, fromCaller: !!options.system, contentBlocks: userContent.length }, "system prompt built");

  const unattended = options.unattended ?? false;
  if (options.streaming) {
    // Lead the stream with the turn's HumanMessage id (CC parity: the runtime
    // owns message ids — the client adopts this instead of supplying one).
    // Skipped on `continue` (no new HumanMessage was added) and on resume
    // (that path never reaches runMessage). Tagged with the agent name so
    // subagent streams don't adopt onto the home thread.
    const inner = await engine.stream(state, sid, unattended, options);
    return (async function* () {
      if (!options.continue) yield { type: "user_message", id: humanId, agent: options.agentName };
      yield* inner;
    })();
  }
  return runInvoke(state, sid, unattended, options);
}

/** Legacy non-stream wrapper. Still does its own memory/skill side-effects
 *  (fireSyncTurn / fireQueuePrefetch / skill auto-generation) since those
 *  are observation hooks the engine doesn't own. */
async function runInvoke(state: AgentStateType, sessionId: string, unattended: boolean, options: InvokeOptions = {} as InvokeOptions): Promise<string> {
  const engine = await ensureEngine();
  const preMessages = (await loadFullMessages(sessionId).catch(() => [])) as any[];
  const start = Date.now();
  const userInput = typeof state?.messages?.[state.messages.length - 1]?.content === "string" ? (state.messages[state.messages.length - 1].content as string) : "";
  try {
    const text = await engine.sync(state, sessionId, unattended, options);
    try {
      const { loadFullMessages } = await import("@/services/session/sessions.js");
      const postMessages = (await loadFullMessages(sessionId)) as any[];
      void fireSyncTurn({ sessionId }, userInput, text);
      void fireQueuePrefetch({ sessionId }, userInput);
      const postDelta = postMessages.slice(preMessages.length);
      void runPipeline({ sessionId, userInput, preMessages, postMessages: postDelta, startedAt: start, endedAt: Date.now() }).catch((e: any) => log.warn({ err: e?.message }, "skill learn failed"));
    } catch {}
    return text;
  } catch (e: any) {
    log.error({ err: e.message, sessionId }, "Invoke failed");
    return `Error: ${e.message}`;
  }
}

/** Legacy resume wrapper — kept for any direct callers; the engine owns
 *  the canonical resume path now. */
export async function runResume(options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  const engine = await ensureEngine();
  return engine.resume(options.sessionId, options);
}

void persistCheckpoint;
void getChatAgent;
void (null as unknown as BaseMessage);
void agentReady;
void loadConfig;
void _model;
void getEffectiveModelConfig;
void getMsgType;
void extractText;
void runMessage;
void runResume;