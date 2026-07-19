import { HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import { RunnableConfig } from "@langchain/core/runnables";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { INTERRUPT, isInterrupted, Command } from "@langchain/langgraph";
import { join } from "path";
import { loadConfig, getLuckyDir, getSessionPersona } from "@/config/index.js";
import { getEffectiveProvider, getEffectiveModelConfig } from "@/services/providers.js";
import { getTransportForModel } from "./transports/index.js";
import { wrapAsPassthrough } from "./tools.js";
import { buildPersonaPrompt } from "@/services/persona.js";
import { getSession, createSession } from "@/services/sessions.js";
import { compileGraph } from "./graph.js";
import type { AgentMode } from "./state.js";
import { SUMMARY_INPUT_FRACTION, compactMessages, extractText, getMsgType, stripCompactionMarkers } from "./nodes.js";
import { getCompactPrompt } from "./prompt.js";
import { countTokens } from "@/utils/token-utils.js";
import logger from "@/utils/logger.js";

const log = logger("agent");

const systemPromptTemplate = SystemMessagePromptTemplate.fromTemplate(
  ["<caller>\n{caller}\n</caller>", "{persona}", "{knowledge_context}", "{skills}", "{team}", "{notes_block}", "{provider_block}"].join("\n\n")
);

async function buildSystemPrompt(sessionId: string, personaId: string, caller?: string, selfName = "main"): Promise<string> {
  let knowledge = "", skills = "";
  try { const { loadKnowledgeContext } = await import("@/services/knowledge.js"); knowledge = await loadKnowledgeContext(); } catch {}
  try { const { loadAll } = await import("@/services/skill.js"); skills = await loadAll(); } catch {}
  const persona = await buildPersonaPrompt(personaId, sessionId);
  let notesBlock = "";
  try {
    const { buildPromptBlock, ensureNotesDir } = await import("@/services/memory-notes.js");
    ensureNotesDir();
    notesBlock = buildPromptBlock(sessionId) ?? "";
  } catch {}
  let providerBlock = "";
  try {
    const { fireSystemPromptBlock } = await import("@/services/providers/memory/hooks.js");
    providerBlock = await fireSystemPromptBlock({ sessionId });
  } catch {}
  // Team roster (Claude Code subagent model): list the OTHER registered
  // agents so this one can self-dispatch without a user @mention — the
  // leader picks a specialist from this list and calls `subagent`. Computed
  // fresh each turn from the in-memory registry, so it's stable across turns
  // except when an agent is added/removed (a one-time prompt-cache miss).
  // Empty when this is the only agent — no block, no token cost.
  let team = "";
  try {
    const { listAgents } = await import("@/agents/registry.js");
    const peers = listAgents().filter((a) => a.name !== selfName);
    // Plugin-contributed agent templates are dispatchable the same way as live
    // peers (the subagent tool spawns them on demand) — advertise them too.
    let pluginLines: string[] = [];
    try {
      const { getPluginAgents } = await import("@/services/plugins/agents.js");
      pluginLines = getPluginAgents()
        .filter((a) => a.name !== selfName && !peers.some((p) => p.name === a.name))
        .map((a) => `- @${a.name}${a.description ? ` — ${a.description}` : ""}`);
    } catch {}
    if (peers.length || pluginLines.length) {
      const lines = [
        ...peers.map((a) => `- @${a.name}${a.description ? ` — ${a.description}` : ""}`),
        ...pluginLines,
      ];
      team = "<team>\nRegistered agents you can dispatch focused work to via the `subagent(name, prompt)` tool. Each runs in its own session and its reply returns to you as the tool result — pick the specialist that fits, or fan out to several in one call with `name=[\"a\",\"b\"]` and a parallel `prompt` array. When the user addresses a message to `@name`, route it to that agent with `subagent(name, prompt)` and then continue from its reply. Synthesize the final answer yourself from each peer's reply — don't delegate understanding by re-dispatching the synthesis step; you own the conclusion.\n" + lines.join("\n") + "\n</team>";
    }
  } catch {}

  const msg = await systemPromptTemplate.format({
    persona: persona,
    knowledge_context: knowledge,
    skills: skills,
    team,
    notes_block: notesBlock,
    provider_block: providerBlock,
    caller: caller ?? "",
  });
  return msg.content as string;
}

// ── Compiled graphs ──
let compiled: ReturnType<typeof compileGraph> | null = null;
let compiledStreaming: ReturnType<typeof compileGraph> | null = null;
let initialized = false;

// ── Per-thread in-flight gate ──
// Two requests against the same sessionId would each spawn a LangGraph
// run, double-charge the LLM, and race the SQLite checkpoint. We
// keep at most one live run per thread — a new request aborts the
// previous one and takes over. The previous run is told via `signal`
// so it can unwind its `for await` loop and stop emitting chunks. Each
// entry also carries a completion promise so a background writer can
// defer its checkpoint update via whenSessionIdle until the turn ends,
// instead of racing the same checkpoint mid-run.
//
// Implementation lives in `src/agents/runtime/inflight-gate.ts` (extracted
// in v2 so the seam is unit-testable without spinning up LangGraph).
import { InflightGate } from "./runtime/inflight-gate.js";
import { resolveModelId } from "./runtime/model-resolver.js";
const inflight = new InflightGate();

/** Back-compat surface — kept stable so existing callers (`cron` / `task`
 *  writeback, registry meta) keep working. New callers should prefer the
 *  gate instance directly. */

/** Resolve once no run is live on `sid`. Re-checks after each completion
 *  settles so a run spawned while awaiting is also waited out — only a
 *  genuinely idle checkpoint is safe to write without derailing the
 *  in-flight turn. */
export function whenSessionIdle(sid: string): Promise<void> {
  return inflight.whenIdle(sid);
}

/** True iff `sid` has an active LLM call in flight. Background writers
 *  (`kind:"write"`) don't count — they don't own the turn, the live run does.
 *  Used by cron/task delivery to gate continuation: firing invoke while a run
 *  is live would race the existing turn's checkpoint. */
export function isSessionRunning(sid: string): boolean {
  return inflight.isRunning(sid);
}

/** Run `fn` while holding a brief exclusive "write" slot on `sid`, so a turn
 *  starting concurrently waits for the write instead of racing the same
 *  checkpoint. Used by background cron/task result writeback: it waits for any
 *  live run to drain, then claims the slot — the idle re-check to `inflight.set`
 *  spans no `await`, so no turn can slip into that gap, and once the write entry
 *  is set a new runMessage sees `kind:"write"` and waits for it to finish. */
export function withSessionWriteSlot<T>(sid: string, fn: () => Promise<T>): Promise<T> {
  return inflight.withWriteSlot(sid, fn);
}

// ── LLM factory ──
export async function createLLM(streaming: boolean, sessionId?: string, signal?: AbortSignal) {
  const config = loadConfig();
  const modelId = await resolveModelId(sessionId, config.defaults?.model?.primary || "", getSession);
  const modelInfo = getEffectiveModelConfig(modelId);
  const provider = getEffectiveProvider(modelInfo!.provider);
  const baseConfig = { configuration: { baseURL: provider!.baseUrl }, timeout: 120_000 };
  // Streaming client honors the configured maxTokens; non-streaming (task/cron) is capped at the
  // SDK's cutoff — max_tokens above it implies a >10min run and is refused. Passing maxTokens
  // explicitly avoids the SDK's tiny default floor for unknown models, which chops large tool-call
  // args mid-output (the "write tool truncated my content" symptom; the tool itself never truncates).
  const maxTokens = streaming ? modelInfo!.model.maxTokens : 21333;
  if (provider!.api.startsWith("openai") || provider!.api === "ollama") {
    // streamUsage makes the OpenAI-compatible stream emit a trailing usage
    // chunk so the checkpointed AIMessage carries usage_metadata — without it
    // every streaming turn (the main chat path) records zero tokens. Ollama
    // skips it: older builds reject stream_options.
    const streamUsage = streaming && provider!.api !== "ollama";
    return new ChatOpenAI({ apiKey: provider!.apiKey || "not-needed", model: modelInfo!.model.id, maxTokens, ...baseConfig, streaming, streamUsage, signal } as any);
  }
  // For Anthropic, `signal` is plumbed at the top level so per-call
  // invokes abort; `clientOptions.signal` only governs the underlying
  // SDK client's lifecycle (transport teardown), not in-flight calls.
  return new ChatAnthropic({ apiKey: provider!.apiKey, model: modelInfo!.model.id, maxTokens, clientOptions: { baseURL: provider!.baseUrl }, streaming, signal, ...baseConfig } as any);
}

// ── Init (lazy, single-flight) ──
// initAgent used to run inline at startup and block bind via whenIdle.
// Now it kicks off on first `agentReady()` call (single-flight — concurrent
// callers share the same Promise) so the graph compile happens lazily and
// the server can bind before graph is ready. First chat pays a one-shot
// compile cost; subsequent chats hit the cached `compiled` immediately.
let initPromise: Promise<void> | null = null;

export async function initAgent(): Promise<void> {
  return (initPromise ??= doInit());
}

async function doInit(): Promise<void> {
  if (initialized) return;
  const config = loadConfig();
  if (!getEffectiveModelConfig(config.defaults?.model?.primary || "")) {
    log.warn("No model config — agent not initialized");
    return;
  }

  const modelId = config.defaults?.model?.primary || "";
  const modelCfg = getEffectiveModelConfig(modelId)?.model;
  const ctxWindow = modelCfg?.contextWindow ?? 64000;
  const maxOut = modelCfg?.maxTokens ?? 0;
  const transport = getTransportForModel(modelId);

  compiled = compileGraph(await createLLM(false), transport, ctxWindow, maxOut);
  compiledStreaming = compileGraph(await createLLM(true), transport, ctxWindow, maxOut);
  initialized = true;
}

/** Awaitable gate: returns the init Promise (already in-flight or done).
 *  Every entry point that needs `compiled` / `compiledStreaming` ready
 *  must `await agentReady()` first. */
export function agentReady(): Promise<void> {
  return (initPromise ??= doInit());
}

// ── Helpers ──
async function ensureSession(sid: string) { await createSession(sid); }

// ── Types ──
export interface InvokeOptions {
  sessionId: string;
  streaming?: boolean;
  unattended?: boolean;
  /** Re-entrant invoke: a nested `subagent` call that runs inside its
   *  CALLER's graph on the SAME session. The caller's run already owns the
   *  per-thread inflight gate, so a re-entrant invoke neither aborts the
   *  prior entry nor sets/clears its own — otherwise the sub-tool would tear
   *  down its own parent mid-turn. The caller's `signal` still governs abort. */
  reentrant?: boolean;
  /** Interactive approval mode (TUI only — cron/task always run unattended).
   *  Threads into `configurable.mode`, read by callModel's approval gate and
   *  bindTools filter. Defaults to "default". */
  mode?: AgentMode;
  resume?: { behavior?: "allow" | "deny"; option?: "accept-once" | "accept-session" | "reject"; destination?: "userSettings" | "projectSettings" | "localSettings" | "session"; feedback?: string; selected?: number; custom?: string; answers?: Record<string, string> };
  task?: { name: string; description: string };
  tools?: Array<{ type: string; function?: any; name?: string; description?: string; input_schema?: any }>;
  system?: string;
  /** Per-call abort signal. Plumbed into the LLM client (so a client
   *  disconnect tears down the underlying fetch) and into the compiled
   *  graph's `for await` loop (so we stop yielding chunks). Combined
   *  with the per-thread `inflight` gate in `runMessage`, this is
   *  how a slow provider — or a renderer that navigated away — stops
   *  consuming the event loop. */
  signal?: AbortSignal;
  /** Name of the current agent (registry key). `"main"` for the top-level
   *  user session; the `subagent` tool sets it on recursive spawns so
   *  cycle detection can walk the parent chain. */
  agentName?: string;
  /** Multimodal content blocks (text + image_url + input_audio + file + ...).
   *  When provided, takes precedence over the string `message` for the
   *  constructed HumanMessage. Each block is forwarded as-is to the LLM. */
  content?: any[];
  /** Active TTS preset — passed through to the TTS engine so the
   *  voice / speed / volume / provider-specific extras match the
   *  renderer's selection. The renderer is the source of truth
   *  for these preferences. */
  tts?: { provider: string; voice: string; speed: number; volume: number; pitch: number; extras?: Record<string, unknown> };
  /** Stream hook used by the subagent tool to forward tagged peer
   *  chunks back to the home SSE consumer. Only meaningful when the
   *  call is initiated from inside the subagent dispatch loop —
   *  the home user-facing chat route leaves it undefined and reads
   *  chunks directly from the generator. */
  onChunk?: (chunk: StreamChunk) => void;
}

/** One entry in an `interrupt` chunk's approvals list. `args` is opaque (the
 *  window pretty-prints it); `diff` is a precomputed unified-diff preview for
 *  mutating file tools; `canAlwaysAllow` gates the "don't ask again" option. */
export type ApprovalEntry = {
  toolCallId: string;
  toolName: string;
  args: any;
  riskLevel: string;
  reason: string;
  diff?: string;
  canAlwaysAllow?: boolean;
};

export type StreamChunk =
  | string
  | { type: "token"; content: string; agent?: string }
  | { type: "thinking"; content: string; agent?: string }
  | { type: "thinking_start"; agent?: string }
  | { type: "message_start"; agent?: string }
  | { type: "tool_start"; name: string; toolCallId: string; input: any; argsText?: string; agent?: string }
  | { type: "tool_end"; name: string; toolCallId?: string; output: string; agent?: string }
  | { type: "interrupt"; approvals: ApprovalEntry[]; agent?: string }
  | { type: "phase"; phase: string; agent?: string }
  | { type: "retry"; attempt: number; max: number; delayMs: number; error: string; agent?: string }
  | { type: "error"; errors: Array<{ node: string; message: string; timestamp: number }>; agent?: string };

// ── Public API ──
export async function invoke(message: string, options: InvokeOptions & { streaming: true }): Promise<AsyncGenerator<StreamChunk>>;
export async function invoke(message: string, options: InvokeOptions & { streaming?: false }): Promise<string>;
export async function invoke(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>>;
export async function invoke(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  await agentReady();
  if (!compiled || !compiledStreaming) {
    // Distinguish "no provider" (user-fixable via providers.json) from
    // other init failures (compile error, bad schema) so the renderer
    // can prompt the user to add a provider instead of just showing
    // "check model config".
    const cfg = loadConfig();
    if (!getEffectiveModelConfig(cfg.defaults?.model?.primary || "")) {
      throw new Error(`No LLM provider configured — add one to ${join(getLuckyDir(), "providers.json")} (see schema in src/config/schemas.ts) and set defaults.model.primary in ${join(getLuckyDir(), "config.json")}`);
    }
    throw new Error("Agent init failed — check model config");
  }
  if (options.resume) return runResume(options);
  return runMessage(message, options);
}

async function runMessage(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  await ensureSession(options.sessionId);
  const sid = options.sessionId;
  // Warm the memory prefetch BEFORE the graph runs so the embedding search
  // has the whole initSession→routeIntent gap to finish; callModel consumes
  // the cache with a bounded wait (Hermes mem0-plugin parity). Multimodal
  // content falls back to its text portion so recall still has a query.
  const memoryQuery = message || extractText(options.content ?? []);
  try {
    const { fireTurnStart } = await import("@/services/providers/memory/hooks.js");
    void fireTurnStart({ sessionId: sid }, memoryQuery);
  } catch {}
  // The MD-notes snapshot is per-session and frozen for the whole session
  // (Hermes parity: writes land on disk + tool responses, never back in the
  // prompt mid-session) so the system-prompt prefix stays byte-stable and
  // Anthropic prompt cache survives across turns.

  const reentrant = options.reentrant ?? false;
  // Per-thread gate: if a previous run is still active on this session,
  // abort it before starting the new one. Aborting the prior run is
  // preferable to a 409 — the user's new message is the one they want
  // answered; the old stream is no longer relevant. Skipped for a re-entrant
  // nested invoke (same session as the caller) — the caller's graph run
  // already holds this session's entry, and re-entering would abort the
  // caller's own turn.
  const acquired = reentrant
    ? null
    : await inflight.acquireRun(sid, { callerSignal: options.signal });
  const signal = acquired?.signal ?? options.signal ?? new AbortController().signal;

  const state: any = { sessionId: sid, personaId: getSessionPersona(sid) || "lucky" };

  if (options.task) {
    state.taskContext = { type: "task" as const, taskId: `task-${Date.now()}`, name: options.task.name, description: options.task.description, createdAt: Date.now() };
    log.info({ task: options.task.name, sessionId: sid }, "Task execution triggered");
  }

  // Compose the system prompt through buildSystemPrompt — the template
  // owns the layout (persona + knowledge + skills + notes + caller
  // system). runMessage just hands `options.system` through; no manual
  // concatenation at the call site. Recall (memory_context) is NOT here —
  // it's injected into the user message at callModel time (Hermes parity).
  // PLAN MODE injects its constraint through the caller ({caller}) slot so
  // the shared template stays untouched. The bindTools filter has already
  // removed non-read-only tools, so the prompt only states the constraint
  // (the LLM sees the actual available set via bindTools) and asks for the
  // plan as a text response — matching Claude Code's plan mode, which never
  // routes through an `ask` tool. The user shifts out of plan mode manually
  // to execute.
  const planMode = options.mode === "plan"
    ? "You are in PLAN MODE. Only read-only tools are available; do NOT execute changes. Investigate, then output a concrete step-by-step plan as your response. The user will switch out of plan mode to execute it."
    : "";
  const caller = options.system ? `${planMode}\n\n${options.system}` : planMode;
  const prompt = await buildSystemPrompt(sid, state.personaId, caller, options.agentName);
  const userContent: any[] = options.content ?? (message ? [{ type: "text", text: message }] : []);
  // Empty user turn — providers (Anthropic 400 "输入不能为空", OpenAI
  // empty-messages 400) reject an empty HumanMessage. Drop a placeholder
  // so the cron / task scratch session still has a turn to answer.
  if (userContent.length === 0) {
    userContent.push({ type: "text", text: "[scheduled task — please execute the latest instructions]" });
  }
  // Stamp the user message with the wall-clock time it was sent. The
  // usage aggregation reads this back via `additional_kwargs.createdAt`
  // so historical buckets line up with the actual conversation date
  // instead of "today" for every old message.
  const userTs = Date.now();
  const human = new HumanMessage({ content: userContent, additional_kwargs: { createdAt: userTs } } as any);
  // Stable id on the system message so messagesStateReducer replaces the
  // prior turn's prompt in place instead of appending — without this,
  // every runMessage() call leaves a stale SystemMessage in the
  // checkpoint, which the live2d SessionDetail view renders as N copies
  // (one per turn — hundreds after a long session).
  state.messages = prompt
    ? [new SystemMessage({ content: prompt, id: "__system_prompt__" }), human]
    : [human];
  log.info({ sid, promptLen: prompt.length, fromCaller: !!options.system, contentBlocks: userContent.length }, "system prompt built");

  // ── Gateway Session Hygiene (pre-flight safety net) ───────────────
  // Pre-flight check before the agent runs: if the session bloated to
  // ≥ 85% of the context window BETWEEN turns (e.g. the user pasted a
  // long document while idle), compress NOW so the agent's first call
  // doesn't blow up. The 85% threshold is intentionally higher than
  // the agent-internal 50% trigger — the safety net catches only what
  // the primary trigger missed. Without this layer, sessions that grow
  // between turns hard-fail on the first LLM call. See the 50%-vs-85%
  // note on `config.compaction.threshold` for the design rationale.
  try {
    await maybeGatewayCompress(sid);
  } catch (e) {
    log.warn({ sessionId: sid, err: (e as Error).message }, "gateway compress failed — proceeding without");
  }

  const unattended = options.unattended ?? false;
  const opts = { ...options, signal };
  // Streaming returns an UNCONSUMED async generator: a `finally` on this
  // synchronous return path would fire before the caller iterates a single
  // chunk, dropping the inflight entry while the turn is still live (two
  // concurrent runs on one thread would then double-charge the LLM and race
  // the checkpoint). Top-level cleanup therefore moves into the generator's
  // own lifecycle — it runs on exhaustion, an early `return()` from a
  // `break`, or a throw. A re-entrant nested invoke never owned the entry,
  // so it returns the stream as-is and leaves cleanup to its caller.
  if (opts.streaming) {
    const stream = runStream(state, sid, unattended, opts);
    if (reentrant) return stream;
    return (async function* () {
      const gen = await stream;
      try { yield* gen; }
      finally { acquired?.finish(); }
    })();
  }
  try {
    return await runInvoke(state, sid, unattended, opts);
  } finally {
    acquired?.finish();
  }
}

/** Gateway Session Hygiene — runs BEFORE the agent processes a message.
 *  If the session's live prompt size has crossed the FIXED 85% token
 *  threshold OR has exceeded 400 messages, run the same
 *  compression flow (`compactMessages`) and persist the result.
 *  The next `loadFullMessages` call returns the compacted state,
 *  so the agent's first LLM call sees a smaller prompt.
 *
 *  Both thresholds are non-configurable (see `gateway-hygiene.ts`):
 *  the 50% trigger is the user's knob, the
 *  85% / 400-msg safety net is the last line of defence. This is
 *  the catch-all for sessions that bloated between turns — the
 *  agent-internal 50% trigger only fires AFTER the LLM starts
 *  streaming, so without this layer a 1M-token session that
 *  crosses 85% during idle time would hard-fail on the first call.
 *
 *  Best-effort: any error is logged and swallowed so a bad compact
 *  never blocks the user's request — they get a degraded turn
 *  instead of a 500. */
async function maybeGatewayCompress(sessionId: string): Promise<void> {
  const { GATEWAY_TOKEN_THRESHOLD, GATEWAY_MIN_MESSAGES } = await import("@/services/gateway-hygiene.js");
  const { loadFullMessages } = await import("@/services/sessions.js");
  const { getEffectiveModelConfig } = await import("@/services/providers.js");
  const { compactMessages } = await import("./nodes.js");
  const { updateAgentState } = await import("./index.js");
  const messages = await loadFullMessages(sessionId);
  if (messages.length < GATEWAY_MIN_MESSAGES) return; // cold / too short to compress
  // Estimate current tokens: prefer the latest assistant's `inputTokens`
  // (real provider-reported size of the last call), fall back to BPE.
  let currentTokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && typeof m.inputTokens === "number" && m.inputTokens > 0) {
      currentTokens = m.inputTokens;
      break;
    }
  }
  if (currentTokens === 0) {
    for (const m of messages) {
      if (typeof m.tokenCount === "number") currentTokens += m.tokenCount;
    }
  }
  // Pull contextWindow from the model config the session is bound to.
  const { getSession } = await import("@/services/sessions.js");
  const session = await getSession(sessionId);
  if (!session) return;
  const modelInfo = getEffectiveModelConfig(session.config.model);
  const window = modelInfo?.model.contextWindow ?? 0;
  if (window <= 0) return;
  const ratio = currentTokens / window;
  if (ratio < GATEWAY_TOKEN_THRESHOLD) return;
  log.warn({ sessionId, currentTokens, window, ratio, threshold: GATEWAY_TOKEN_THRESHOLD }, "gateway hygiene: token ratio exceeded");
  await runGatewayCompact(sessionId, messages, "token-ratio", window);
}

/** Shared compact + persist path for both triggers. */
async function runGatewayCompact(sessionId: string, messages: any[], reason: string, window: number): Promise<void> {
  const cfg = loadConfig();
  const { compactMessages } = await import("./nodes.js");
  const { updateAgentState } = await import("./index.js");
  // Summariser runs as a direct LLM call, NOT through invoke(). Recursing
  // through the graph re-enters runMessage → maybeGatewayCompress → another
  // compact, with the per-thread inflight gate aborting each prior run
  // before it completes (the deadlock test_vision hit).
  const llmCall = async (msgs: any[]) => {
    const llm = await createLLM(false, sessionId);
    const { repairMessageSequence } = await import("./message-filter.js");
    return await llm.invoke(repairMessageSequence(msgs));
  };
  const summaryPrompt = "Summarise the earlier conversation into a compact paragraph that preserves the user's intent, decisions made, and any open threads.";
  const compacted = await compactMessages(messages, summaryPrompt, llmCall, cfg.compaction.keepRecentTokens, cfg.compaction.summaryMaxTokens, cfg.compaction.toolOutputTrimChars, countTokens, Math.floor(window * SUMMARY_INPUT_FRACTION));
  if (!compacted) return;
  // Individual RemoveMessage entries instead of REMOVE_ALL_MESSAGES —
  // REMOVE_ALL_MESSAGES clears the channel to {} (non-iterable), crashing
  // getState() / sessions.ts reads. Same fix as compactContext. Guard the
  // id: id-less RemoveMessage sentinels don't match anything and serialize
  // as {} into the channel — next LLM call crashes with MESSAGE_COERCION_FAILURE.
  const { RemoveMessage } = await import("@langchain/core/messages");
  const current = (await getAgentState(sessionId))?.values?.messages ?? [];
  const removeOld = (Array.isArray(current) ? current : [])
    .filter((m: any) => typeof m?.id === "string")
    .map((m: any) => new RemoveMessage({ id: m.id }));
  await updateAgentState(sessionId, {
    messages: [...removeOld, ...compacted],
  });
  log.info({ sessionId, reason, before: messages.length, after: compacted.length }, "gateway hygiene: compaction done");
}

function graphConfig(sessionId: string, unattended: boolean, options: InvokeOptions = {} as InvokeOptions): RunnableConfig {
  // Frontend-passed tools (e.g. live2d_expression) are wrapped as passthrough
  // DynamicTools and threaded into the graph's configurable so the LLM bind
  // + custom tools node can pick them up. Backend doesn't execute them — the
  // real effect runs client-side via SSE tool_start.
  const passedTools = (options.tools ?? []).map(wrapAsPassthrough);
  return {
    recursionLimit: 100,
    configurable: {
      thread_id: sessionId,
      sessionId,
      unattended,
      mode: options.mode ?? "default",
      agentName: options.agentName ?? "main",
      ...(passedTools.length > 0 ? { extraTools: passedTools } : {}),
      // Subagent peer-dispatch reads `onChunk` from configurable so it can
      // re-tag and forward peer chunks back to the home SSE consumer. Only
      // present on the top-level user-facing call (the chat route wires it);
      // nested invokes and cron/task runs leave it absent.
      ...(options.onChunk ? { onChunk: options.onChunk } : {}),
    },
    // LangGraph accepts `signal` at the top level of the RunnableConfig
    // and forwards it to every node that takes one. Without this the
    // compiled graph would have no way to learn about client-side aborts.
    ...(options.signal ? { signal: options.signal } : {}),
  };
}

async function runInvoke(state: any, sessionId: string, unattended: boolean, options: InvokeOptions = {} as InvokeOptions): Promise<string> {
  // Snapshot pre-messages for the skill-learn diff. We capture the
  // full message objects (not just ids) because buildTrajectory needs
  // to walk `.kwargs.tool_calls` / `.kwargs.content` to reconstruct
  // the tool-call sequence — ids alone would always produce an empty
  // trajectory. Cheap: loadFullMessages is a single readonly SQL.
  let preMessages: any[] = [];
  const start = Date.now();
  try {
    const { loadFullMessages } = await import("@/services/sessions.js");
    preMessages = await loadFullMessages(sessionId);
  } catch { /* module not ready — fine */ }
  try {
    const result = await compiled!.invoke(state, graphConfig(sessionId, unattended, options));

    if (isInterrupted(result)) {
      return `[Interrupted: ${(result as any)[INTERRUPT]?.map((i: any) => i.value?.type).join(", ")}]`;
    }

    // Mirror checkpoint state to session file for external consumers
    const lastAi = [...result.messages].reverse().find((m: any) => getMsgType(m) === "ai");
    const errors = result.errors?.length ? `\n[Errors: ${result.errors.map((e: any) => `${e.node}: ${e.message}`).join("; ")}]` : "";
    log.debug({ sessionId, elapsed: Date.now() - start }, "Invoke complete");
    {
      const assistantText = extractText(lastAi?.content || "");
      const userInput = typeof state?.messages?.[state.messages.length - 1]?.content === "string"
        ? state.messages[state.messages.length - 1].content
        : "";
      try {
        const { fireSyncTurn, fireQueuePrefetch } = await import("@/services/providers/memory/hooks.js");
        void fireSyncTurn({ sessionId }, userInput, assistantText);
        void fireQueuePrefetch({ sessionId }, userInput);
      } catch {}
    }
    // Fire-and-forget the 5-stage skill auto-generation. Skipped
    // entirely when the user hasn't enabled autoLearn in config.
    // `preMessages` is the pre-turn snapshot (full message objects).
    // `postMessages` is the graph's full result.messages — diffing
    // post.slice(preLen) gives the messages produced during this turn
    // without an extra SQL read.
    try {
      const preLen = preMessages.length;
      const postMessages = (result.messages ?? []).slice(preLen);
      const userInput = typeof state?.messages?.[state.messages.length - 1]?.content === "string"
        ? state.messages[state.messages.length - 1].content
        : "";
      const { runPipeline } = await import("@/services/skill-learner.js");
      void runPipeline({
        sessionId,
        userInput,
        preMessages,
        postMessages,
        startedAt: start,
        endedAt: Date.now(),
      }).catch((e: any) => log.warn({ err: e?.message }, "skill learn failed"));
    } catch {}
    return (extractText(lastAi?.content || "") || "No response") + errors;
  } catch (e: any) {
    log.error({ err: e.message, sessionId }, "Invoke failed");
    return `Error: ${e.message}`;
  }
}

async function runStream(state: any, sessionId: string, unattended: boolean, options: InvokeOptions = {} as InvokeOptions): Promise<AsyncGenerator<StreamChunk>> {
  return (async function* () {
    const cfg = graphConfig(sessionId, unattended, options);
    const stream = await compiledStreaming!.stream(state, { ...cfg, streamMode: ["messages", "values"] as any } as any);
    yield* processStream(stream, sessionId, options.signal, options.agentName);
  })();
}

async function runResume(options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  const r = options.resume!;
  const cmd = new Command({ resume: r });
  const unattended = options.unattended ?? false;
  const cfg = graphConfig(options.sessionId, unattended, options);
  log.info({ sessionId: options.sessionId, behavior: r.behavior, unattended }, "Resuming after interrupt");

  if (options.streaming) {
    return (async function* () {
      const stream = await compiledStreaming!.stream(cmd as any, { ...cfg, streamMode: ["messages", "values"] as any } as any);
      yield* processStream(stream, options.sessionId, options.signal, options.agentName);
    })();
  }

  try {
    const result = await compiled!.invoke(cmd as any, cfg);
    if (isInterrupted(result)) return `[Interrupted]`;
    const lastAi = [...result.messages].reverse().find((m: any) => getMsgType(m) === "ai");
    return extractText(lastAi?.content || "") || "Done";
  } catch (e: any) {
    log.error({ err: e.message, sessionId: options.sessionId }, "Resume failed");
    return `Error: ${e.message}`;
  }
}

// ── Stream processor ──
function extractInterrupt(obj: any): StreamChunk | null {
  if (!isInterrupted(obj)) return null;
  const approvals: ApprovalEntry[] = [];
  for (const i of ((obj as any)[INTERRUPT] as Array<{ value?: any }> || [])) {
    const v = i.value;
    if (v?.type === "tool_approval") {
      for (const a of v.approvals ?? []) approvals.push(a);
    } else if (v?.type === "ask") {
      // ask carries the question payload as `args` so every approval entry has
      // the same wire shape. CC AskUserQuestion parity: the only shape is
      // `{questions: [{question, header, options, multiSelect?}]}` — single-
      // question asks ride as a one-element `questions` array.
      approvals.push({
        toolCallId: "ask",
        toolName: "ask",
        args: { questions: v.questions ?? [] },
        riskLevel: "low",
        reason: v.questions?.[0]?.question ?? "",
      });
    }
  }
  if (!approvals.length) return null;
  return { type: "interrupt", approvals };
}

async function* processStream(stream: AsyncIterable<any>, sessionId: string, signal?: AbortSignal, agentName?: string): AsyncGenerator<StreamChunk> {
  let collected: BaseMessage[] | null = null;
  let errorCount = 0;
  const start = Date.now();
  // Stamp every chunk with the owning agent. `agentName` is set on the
  // recursive subagent-dispatch path so peer chunks carry `agent` for the
  // renderer to route into a per-agent bubble. processStream is a pure
  // generator — forwarding to the home SSE consumer is the caller's job
  // (the chat route reads home chunks straight off the generator; the
  // subagent tool's dispatch loop forwards peer chunks via its own
  // `forwardChunk`). An `onChunk` side-effect here would write every chunk
  // twice on the home path — once here, once in the route's own loop.
  const tag = (c: StreamChunk): StreamChunk => {
    if (typeof c === "string") return agentName ? { type: "token", content: c, agent: agentName } : c;
    return agentName ? ({ ...c, agent: agentName } as StreamChunk) : c;
  };
  const emit = (c: StreamChunk): StreamChunk => tag(c);
  // Accumulate tool_call_chunks across stream chunks (Anthropic streams args incrementally)
  const toolAcc: Map<number, { id?: string; name?: string; argsStr?: string }> = new Map();
  // Track emitted tool IDs to deduplicate across streaming chunks
  const emittedToolIds = new Set<string>();
  // Phase dedup: the LangGraph `values` stream emits a checkpoint replay
  // snapshot at stream start which carries the previous turn's
  // `phase:"done"` before initSession overwrites it. Track the last
  // phase we *actually* emitted to the client and skip duplicates; the
  // first dedupe-window drop swallows the stale value, then initSession's
  // `phase:"routing"` (which is different) flows through normally.
  let lastEmittedPhase: string | null = null;
  // Assistant-message id seen in the `messages` stream. A new id = a new
  // callModel output = emit message_start so the renderer can split the
  // bubble per AI reply. Streaming chunks for one message share an id,
  // so the !== check fires once per message, not per chunk.
  let lastAiId: string | null = null;
  // Tracks which AI message we last emitted thinking_start for — one
  // thinking_start per message demarcates a new reasoning region.
  let thinkingFor: string | null = null;

  for await (const chunk of stream) {
    if (signal?.aborted) return;
    const i = extractInterrupt(chunk) ?? (Array.isArray(chunk) ? extractInterrupt((chunk as any)[1]) : null);
    if (i) { yield emit(i); return; }

    if (!Array.isArray(chunk)) continue;
    const [mode, data] = chunk as [string, any];

    if (mode === "messages" && data?.["0"]?.type === "ai") {
      const msg = data["0"];
      if (msg.id && msg.id !== lastAiId) {
        lastAiId = msg.id;
        yield emit({ type: "message_start" });
      }
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      // String content: yield as a single text token (non-streaming full message)
      if (typeof msg.content === "string" && msg.content.length > 0) {
        yield emit({ type: "token", content: msg.content });
      }
      for (const b of blocks) {
        if (b.thinking) {
          if (thinkingFor !== msg.id) { thinkingFor = msg.id; yield emit({ type: "thinking_start" }); }
          yield emit({ type: "thinking", content: b.thinking });
        }
        if (b.text) yield emit({ type: "token", content: b.text });
      }
      // OpenAI-compatible reasoning models (minimax / o-series / deepseek-r1)
      // stream reasoning through additional_kwargs.reasoning_content per delta
      // (@langchain/openai maps delta.reasoning_content → additional_kwargs);
      // Anthropic instead emits content blocks with .thinking, handled above.
      const ak = (msg.additional_kwargs ?? {}) as { reasoning_content?: unknown; reasoning?: unknown };
      const rk = typeof ak.reasoning_content === "string" ? ak.reasoning_content
        : typeof ak.reasoning === "string" ? ak.reasoning : "";
      if (rk) {
        if (thinkingFor !== msg.id) { thinkingFor = msg.id; yield emit({ type: "thinking_start" }); }
        yield emit({ type: "thinking", content: rk });
      }
      // Accumulate incremental tool_call_chunks (args streamed in fragments — concatenate)
      const chunks = msg.tool_call_chunks;
      if (Array.isArray(chunks)) {
        for (const tc of chunks) {
          const idx = tc.index ?? 0;
          const acc = toolAcc.get(idx) || {};
          if (tc.id) acc.id = tc.id;
          if (tc.name) acc.name = tc.name;
          if (tc.args) acc.argsStr = (acc.argsStr ?? "") + String(tc.args ?? "");
          toolAcc.set(idx, acc);
        }
      }
      // Emit tool_start from accumulated tool_call_chunks (try to parse concat'd args)
      for (const [_idx, acc] of toolAcc) {
        if (!acc.name || !acc.argsStr) continue;
        const tcId = acc.id || `tool_${_idx}`;
        if (emittedToolIds.has(tcId)) continue;
        try {
          const input = JSON.parse(acc.argsStr);
          if (typeof input !== "object" || !input || Object.keys(input).length === 0) continue;
          emittedToolIds.add(tcId);
          yield emit({ type: "tool_start", name: acc.name, toolCallId: tcId, input, argsText: acc.argsStr });
        } catch {
          // args not yet complete JSON — wait for more chunks
        }
      }
      // Also try msg.tool_calls for non-streaming / final chunk with parsed args
      const calls = msg.tool_calls;
      if (Array.isArray(calls)) {
        for (const tc of calls) {
          if (!tc.name) continue;
          const tcId = (tc as any).id || crypto.randomUUID();
          if (emittedToolIds.has(tcId)) continue;
          const input = typeof tc.args === "object" && tc.args !== null ? tc.args
            : typeof tc.args === "string"
              ? (() => { try { return JSON.parse(tc.args); } catch { return null; } })()
              : null;
          if (!input || typeof input !== "object" || Object.keys(input).length === 0) continue;
          emittedToolIds.add(tcId);
          yield emit({ type: "tool_start", name: tc.name, toolCallId: tcId, input, argsText: JSON.stringify(input) });
        }
      }
    }

    if (mode === "values" && data) {
      if (data.phase && data.phase !== lastEmittedPhase) {
        lastEmittedPhase = data.phase;
        yield emit({ type: "phase", phase: data.phase });
      }
      if (data.errors?.length) {
        errorCount += data.errors.length;
        yield emit({ type: "error", errors: data.errors });
      }
      if (data.messages) {
        // First values event: seed collected from the actual checkpoint state, don't replay old tool_end
        if (!collected) {
          collected = data.messages;
        } else {
          for (let i = collected.length; i < data.messages.length; i++) {
            const m = data.messages[i];
            if (getMsgType(m) === "tool" || (m as any).type === "tool") {
              const content = typeof (m as any).content === "string" ? (m as any).content : String((m as any).content || "");
              const tcId = (m as any).tool_call_id as string | undefined;
              yield emit({ type: "tool_end", name: (m as any).name || "tool", toolCallId: tcId, output: content });
            }
          }
          collected = data.messages;
        }
      }
    }
  }

  log.debug({ sessionId, elapsed: Date.now() - start, errors: errorCount }, "Stream complete");
}

// ── State inspection ──
export async function getAgentState(sessionId: string) {
  if (!compiled) throw new Error("Not initialized");
  const state = await compiled.getState({ configurable: { thread_id: sessionId } });
  // Guard: REMOVE_ALL_MESSAGES can leave channel_values.messages as {} in the
  // checkpoint. Normalize to [] so all callers (TUI load, sessions API, etc.)
  // can safely iterate. Old corrupted checkpoints get wiped on next compaction.
  if (state && state.values) {
    const vals = state.values as Record<string, unknown>;
    if (vals.messages && !Array.isArray(vals.messages)) {
      vals.messages = [];
    }
  }
  return state;
}

export async function getAgentStateHistory(sessionId: string, limit?: number) {
  if (!compiled) throw new Error("Not initialized");
  // `limit` is optional — when undefined, LangGraph returns every
  // checkpoint it has for the thread. Don't bake a number into the
  // signature; callers that want a cap pass one explicitly. The
  // previous default of 10 was arbitrary and silently truncated
  // long sessions, which is exactly the wrong behaviour for
  // compaction-immutable aggregations.
  const history: any[] = [];
  for await (const s of compiled.getStateHistory({ configurable: { thread_id: sessionId }, ...(limit !== undefined ? { limit } : {}) } as any)) {
    history.push(s);
  }
  return history;
}

export async function updateAgentState(sessionId: string, values: Record<string, unknown>, asNode?: string) {
  if (!compiled) throw new Error("Not initialized");
  return compiled.updateState({ configurable: { thread_id: sessionId } }, values, asNode);
}

// ── Public helpers ──
export function isAgentInitialized(): boolean { return initialized; }
export function getChatAgent(): any { return compiled; }

// ── Session compaction ──
/** Read raw BaseMessage[] from the archive SQLite — used when the checkpoint
 *  is empty (e.g. after prune) but the archive has history. */
async function readArchiveMessages(sessionId: string): Promise<BaseMessage[]> {
  const { join } = await import("path");
  const { existsSync } = await import("fs");
  const { getLuckyDir } = await import("@/config/index.js");
  const { decodeCheckpoint } = await import("./checkpoint.js");
  const dbPath = join(getLuckyDir(), "sessions", sessionId, "checkpoints.db");
  if (!existsSync(dbPath)) return [];
  const mod = await import("better-sqlite3");
  const Database = (mod as unknown as { default?: unknown }).default ?? mod;
  const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
  try {
    const rows = db.prepare(
      `SELECT message FROM messages WHERE thread_id = ? ORDER BY rowid ASC`,
    ).all(sessionId) as Array<{ message: Buffer | string }>;
    const raws: BaseMessage[] = [];
    for (const r of rows) {
      try { raws.push(decodeCheckpoint(r.message)); } catch { /* skip corrupt */ }
    }
    return raws;
  } catch { return []; }
  finally { db.close(); }
}

export async function compactSession(
  sessionId: string,
  prompt?: string,
  onChunk?: (chunk: { type: string; ratio: number }) => void,
): Promise<{ text: string; before: number; after: number }> {
  try {
    if (!compiled) return { text: "Agent not initialized", before: 0, after: 0 };

    const state = await compiled.getState({ configurable: { thread_id: sessionId } });
    const rawMsgs = (state?.values as any)?.messages;
    let msgs: BaseMessage[] = Array.isArray(rawMsgs) ? rawMsgs : [];

    // Fallback: checkpoint empty but archive has history (e.g. after prune).
    if (msgs.length < 4) {
      const archive = await readArchiveMessages(sessionId);
      if (archive.length >= 4) msgs = archive;
      else return { text: "History too short", before: msgs.length, after: msgs.length };
    }

    const llm = await createLLM(false);
    const previousSummary = msgs.find((m: any) => m.id === "__compaction_summary__")
      ? stripCompactionMarkers(extractText((msgs.find((m: any) => m.id === "__compaction_summary__") as any).content || ""))
      : undefined;

    // Emit progress chunks — same ramp as compactContext node (0→0.1→0.2→tick→0.95→1)
    onChunk?.({ type: "progress", ratio: 0 });
    onChunk?.({ type: "progress", ratio: 0.1 });
    onChunk?.({ type: "progress", ratio: 0.2 });

    const llmStartedAt = Date.now();
    const rampMs = 8_000;
    const tick = setInterval(() => {
      const elapsed = Date.now() - llmStartedAt;
      onChunk?.({ type: "progress", ratio: Math.min(0.9, 0.2 + (elapsed / rampMs) * 0.7) });
    }, 200);

    let compacted: BaseMessage[] | null;
    try {
      const { repairMessageSequence } = await import("./message-filter.js");
      compacted = await compactMessages(msgs, getCompactPrompt(prompt, previousSummary), (m) => llm.invoke(repairMessageSequence(m)), loadConfig().compaction.keepRecentTokens, loadConfig().compaction.summaryMaxTokens, loadConfig().compaction.toolOutputTrimChars, countTokens);
    } finally {
      clearInterval(tick);
    }
    onChunk?.({ type: "progress", ratio: 0.95 });

    if (!compacted) return { text: "Nothing to compact", before: msgs.length, after: msgs.length };

    await compiled.updateState(
      { configurable: { thread_id: sessionId } },
      { messages: compacted, errors: [] } as any,
    );

    onChunk?.({ type: "progress", ratio: 1 });
    log.info({ sessionId, before: msgs.length, after: compacted.length }, "Session compacted");
    return { text: `Compacted. ${msgs.length} → ${compacted.length} messages`, before: msgs.length, after: compacted.length };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error({ sessionId, err: msg }, "compactSession failed");
    return { text: `Compaction failed: ${msg}`, before: 0, after: 0 };
  }
}

