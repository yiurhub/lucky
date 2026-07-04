import { HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import { RunnableConfig } from "@langchain/core/runnables";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { INTERRUPT, isInterrupted, Command } from "@langchain/langgraph";
import { loadConfig, getSessionPersona } from "@/config/index.js";
import { getEffectiveProvider, getEffectiveModelConfig } from "@/services/providers.js";
import { wrapAsPassthrough } from "./tools.js";
import { buildPersonaPrompt } from "@/services/persona.js";
import { getSession, createSession } from "@/services/sessions.js";
import { buildMemoryContext } from "@/services/memory.js";
import { compileGraph } from "./graph.js";
import { DEFAULT_COMPACT_PROMPT, compactMessages, extractText, getMsgType } from "./nodes.js";
import logger from "@/utils/logger.js";

const log = logger("agent");

const systemPromptTemplate = SystemMessagePromptTemplate.fromTemplate(
  // Order matters for cache stability. Caller / persona / knowledge /
  // skills / notes / memory all sit BEFORE the per-turn `memory_context`
  // (which can change every turn when mem0 fires), so the prefix that
  // Anthropic prompt caching keys on stays byte-identical across the
  // whole session as long as the user doesn't mutate MEMORY.md /
  // USER.md / knowledge / skills. Notes are sandwiched between skills
  // and mem0 because they're curated / human-edited and the user
  // can rewrite them — when they do, the cache invalidates for that
  // turn only and re-warms on the next.
  ["<caller>{caller}</caller>", "{persona}", "{knowledge_context}", "{skills}", "{notes_block}", "{memory_context}"].join("\n\n")
);

async function buildSystemPrompt(sessionId: string, personaId: string, userMessage?: string, caller?: string): Promise<string> {
  let knowledge = "", skills = "";
  try { const { loadKnowledgeContext } = await import("@/services/knowledge.js"); knowledge = loadKnowledgeContext(); } catch {}
  try { const { loadAll } = await import("@/services/skill.js"); skills = await loadAll(); } catch {}
  const persona = await buildPersonaPrompt(personaId, sessionId);
  // Strategy-aware memory injection. The MD notes layer is
  // cache-friendly (frozen snapshot, no per-turn cost) so we always
  // inject it when the mode includes MD. The mem0 layer fires only on
  // user turns — `buildMemoryContext` is a vector-store round-trip
  // with non-trivial latency, so it's gated on `userMessage` AND on
  // the mode being `mem0_only` or `md_and_mem0`.
  const cfg = loadConfig();
  const mode = cfg.memory.mode;
  let mem = "";
  let notesBlock = "";
  if (mode === "md_only" || mode === "md_and_mem0") {
    try {
      const { buildPromptBlock, ensureNotesDir } = await import("@/services/memory-notes.js");
      ensureNotesDir();
      notesBlock = buildPromptBlock(sessionId) ?? "";
    } catch { /* notes dir missing — render empty section */ }
  }
  if (userMessage && (mode === "mem0_only" || mode === "md_and_mem0")) {
    // Provider path: the active Provider owns the semantic recall.
    // `firePrefetch` returns `{ block, matches }`; we inject the block
    // into the system prompt just like `buildMemoryContext` used to.
    // When no Provider is active, fall back to the legacy mem0 path
    // so the bundled semantic-recall UX still works.
    try {
      const { firePrefetch } = await import("@/services/providers/provider-hooks.js");
      const ctx = { sessionId };
      const { block } = await firePrefetch(ctx, userMessage);
      if (block) mem = block;
      else mem = await buildMemoryContext(sessionId, userMessage);
    } catch { mem = await buildMemoryContext(sessionId, userMessage); }
  }

  const msg = await systemPromptTemplate.format({
    persona: persona,
    knowledge_context: knowledge,
    skills: skills,
    memory_context: mem,
    notes_block: notesBlock,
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
// run, double-charge the LLM, and race on the SQLite checkpoint. We
// keep at most one live run per thread — a new request aborts the
// previous one and takes over. The previous run is told via `signal`
// so it can unwind its `for await` loop and stop emitting chunks.
const inflight = new Map<string, AbortController>();

// ── LLM factory ──
export async function createLLM(streaming: boolean, sessionId?: string, signal?: AbortSignal) {
  const config = loadConfig();
  let modelId = config.defaults?.model?.primary || "";
  if (sessionId) {
    const s = await getSession(sessionId);
    if (s?.config?.model) modelId = s.config.model;
  }
  const modelInfo = getEffectiveModelConfig(modelId);
  const provider = getEffectiveProvider(modelInfo!.provider);
  const baseConfig = { configuration: { baseURL: provider!.baseUrl }, timeout: 120_000 };
  // Streaming client honors the configured maxTokens; non-streaming (task/cron) is capped at the
  // SDK's cutoff — max_tokens above it implies a >10min run and is refused. Passing maxTokens
  // explicitly avoids the SDK's tiny default floor for unknown models, which chops large tool-call
  // args mid-output (the "write tool truncated my content" symptom; the tool itself never truncates).
  const maxTokens = streaming ? modelInfo!.model.maxTokens : 21333;
  if (provider!.api.startsWith("openai") || provider!.api === "ollama") {
    return new ChatOpenAI({ apiKey: provider!.apiKey || "not-needed", model: modelInfo!.model.id, maxTokens, ...baseConfig, streaming, signal } as any);
  }
  // For Anthropic, `signal` is plumbed at the top level so per-call
  // invokes abort; `clientOptions.signal` only governs the underlying
  // SDK client's lifecycle (transport teardown), not in-flight calls.
  return new ChatAnthropic({ apiKey: provider!.apiKey, model: modelInfo!.model.id, maxTokens, clientOptions: { baseURL: provider!.baseUrl }, streaming, signal, ...baseConfig } as any);
}

// ── Init ──
export async function initAgent(): Promise<void> {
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

  compiled = compileGraph(await createLLM(false), ctxWindow, maxOut);
  compiledStreaming = compileGraph(await createLLM(true), ctxWindow, maxOut);
  initialized = true;
}

// ── Helpers ──
async function ensureSession(sid: string) { if (!await getSession(sid)) await createSession(sid); }

// ── Types ──
export interface InvokeOptions {
  sessionId: string;
  streaming?: boolean;
  unattended?: boolean;
  resume?: { approved?: boolean; feedback?: string; selected?: number; custom?: string };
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
  /** Multimodal content blocks (text + image_url + input_audio + file + ...).
   *  When provided, takes precedence over the string `message` for the
   *  constructed HumanMessage. Each block is forwarded as-is to the LLM. */
  content?: any[];
  /** Active TTS preset — passed through to the TTS engine so the
   *  voice / speed / volume / provider-specific extras match the
   *  renderer's selection. The renderer is the source of truth
   *  for these preferences. */
  tts?: { provider: string; voice: string; speed: number; volume: number; pitch: number; extras?: Record<string, unknown> };
}

export type StreamChunk =
  | string
  | { type: "token"; content: string }
  | { type: "thinking"; content: string }
  | { type: "message_start" }
  | { type: "tool_start"; name: string; toolCallId: string; input: any; argsText?: string }
  | { type: "tool_end"; name: string; toolCallId?: string; output: string }
  | { type: "interrupt"; approvals: Array<{ toolCallId: string; toolName: string; args: any; riskLevel: string; reason: string }> }
  | { type: "phase"; phase: string }
  | { type: "error"; errors: Array<{ node: string; message: string; timestamp: number }> };

// ── Public API ──
export async function invoke(message: string, options: InvokeOptions & { streaming: true }): Promise<AsyncGenerator<StreamChunk>>;
export async function invoke(message: string, options: InvokeOptions & { streaming?: false }): Promise<string>;
export async function invoke(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>>;
export async function invoke(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  if (!compiled || !compiledStreaming) throw new Error("Agent not initialized — call initAgent() first");
  if (options.resume) return runResume(options);
  return runMessage(message, options);
}

async function runMessage(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  await ensureSession(options.sessionId);
  const sid = options.sessionId;
  // Drop any stale MD-notes snapshot from a prior bind. The frozen-
  // snapshot semantics (write-then-snapshot) say the next `buildSystemPrompt`
  // call captures the on-disk file bytes afresh — so the system prompt
  // for THIS turn reflects the user's most recent MEMORY.md / USER.md
  // edits, even though subsequent turns keep using that new snapshot
  // verbatim. We don't drop after every turn because that's the whole
  // point of the frozen cache-friendly read.
  try {
    const { dropSnapshot } = await import("@/services/memory-notes.js");
    dropSnapshot(sid);
  } catch { /* memory-notes disabled or service not ready */ }

  // Per-thread gate: if a previous run is still active on this session,
  // abort it before starting the new one. Aborting the prior run is
  // preferable to a 409 — the user's new message is the one they want
  // answered; the old stream is no longer relevant.
  const prev = inflight.get(sid);
  if (prev && !prev.signal.aborted) {
    log.info({ sessionId: sid }, "chat: aborting prior in-flight run for thread");
    prev.abort();
  }
  const controller = new AbortController();
  inflight.set(sid, controller);
  // Caller-supplied `signal` (from Hono's AbortController) composes with
  // our per-thread gate via `AbortSignal.any(...)` — either fires, the
  // run unwinds.
  const signal = options.signal
    ? (AbortSignal.any ? AbortSignal.any([options.signal, controller.signal]) : controller.signal)
    : controller.signal;

  const state: any = { sessionId: sid, personaId: getSessionPersona(sid) || "lucky" };

  if (options.task) {
    state.taskContext = { type: "task" as const, taskId: `task-${Date.now()}`, name: options.task.name, description: options.task.description, createdAt: Date.now() };
    log.info({ task: options.task.name, sessionId: sid }, "Task execution triggered");
  }

  // Compose the system prompt through buildSystemPrompt — the template
  // owns the layout (persona + knowledge + skills + memory + caller
  // system). runMessage just hands `options.system` through; no manual
  // concatenation at the call site.
  // When the call carries multimodal content, fall back to extracting the
  // text portion for memory recall — otherwise we'd query memory with an
  // empty string and lose relevance.
  const memoryQuery = message || extractText(options.content ?? []);
  const prompt = await buildSystemPrompt(sid, state.personaId, memoryQuery, options.system);
  const userContent: any[] = options.content ?? (message ? [{ type: "text", text: message }] : []);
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
  // Downstream helpers read `options.signal` themselves, so we don't need
  // to re-thread it through `runInvoke` / `runStream`. We do however
  // OWN the inflight-controller and need to clear the map when this
  // call completes (success, failure, or abort) so the next request
  // doesn't find a stale entry.
  const opts = { ...options, signal };
  try {
    if (opts.streaming) return runStream(state, sid, unattended, opts);
    return await runInvoke(state, sid, unattended, opts);
  } finally {
    if (inflight.get(sid) === controller) inflight.delete(sid);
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
  const { GATEWAY_TOKEN_THRESHOLD, GATEWAY_MSG_LIMIT, GATEWAY_MIN_MESSAGES } = await import("@/services/gateway-hygiene.js");
  const { loadFullMessages } = await import("@/services/sessions.js");
  const { getEffectiveModelConfig } = await import("@/services/providers.js");
  const { compactMessages } = await import("./nodes.js");
  const { updateAgentState } = await import("./index.js");
  const messages = await loadFullMessages(sessionId);
  if (messages.length < GATEWAY_MIN_MESSAGES) return; // cold / too short to compress
  // Hard message-count cap — fires regardless of token ratio, so a
  // runaway tool loop or test-fixture bulk-load doesn't slip past.
  if (messages.length > GATEWAY_MSG_LIMIT) {
    log.warn({ sessionId, msgCount: messages.length, limit: GATEWAY_MSG_LIMIT }, "gateway hygiene: msg count exceeded limit");
    await runGatewayCompact(sessionId, messages, "msg-limit");
    return;
  }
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
  await runGatewayCompact(sessionId, messages, "token-ratio");
}

/** Shared compact + persist path for both triggers. */
async function runGatewayCompact(sessionId: string, messages: any[], reason: string): Promise<void> {
  const cfg = loadConfig();
  const { compactMessages } = await import("./nodes.js");
  const { updateAgentState } = await import("./index.js");
  const llmCall = async (msgs: any[]) => {
    const { invoke: agentInvoke } = await import("./index.js");
    return await agentInvoke("__gateway_compact__", {
      sessionId,
      unattended: true,
      streaming: false,
      system: "You are a precise summariser. Output ONLY the summary, no preamble.",
    });
  };
  const summaryPrompt = "Summarise the earlier conversation into a compact paragraph that preserves the user's intent, decisions made, and any open threads.";
  const compacted = await compactMessages(messages, summaryPrompt, llmCall, cfg.compaction.keepRecent, cfg.compaction.summaryMaxChars);
  if (!compacted) return;
  const { REMOVE_ALL_MESSAGES } = await import("@langchain/langgraph");
  await updateAgentState(sessionId, {
    messages: [REMOVE_ALL_MESSAGES, ...compacted],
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
      ...(passedTools.length > 0 ? { extraTools: passedTools } : {}),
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
    yield* processStream(stream, sessionId, options.signal);
  })();
}

async function runResume(options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  const r = options.resume!;
  const cmd = new Command({ resume: r });
  const unattended = options.unattended ?? false;
  const cfg = graphConfig(options.sessionId, unattended, options);
  log.info({ sessionId: options.sessionId, approved: r.approved, unattended }, "Resuming after interrupt");

  if (options.streaming) {
    return (async function* () {
      const stream = await compiledStreaming!.stream(cmd as any, { ...cfg, streamMode: ["messages", "values"] as any } as any);
      yield* processStream(stream, options.sessionId, options.signal);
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
  const approvals: Array<{ toolCallId: string; toolName: string; args: any; riskLevel: string; reason: string }> = [];
  for (const i of ((obj as any)[INTERRUPT] as Array<{ value?: any }> || [])) {
    const v = i.value;
    if (v?.type === "tool_approval") {
      for (const a of v.approvals ?? []) approvals.push(a);
    } else if (v?.type === "ask") {
      // ask carries the question payload as `args` so every approval
      // entry has the same wire shape — the renderer reads
      // `args.message` / `args.options` / `args.allowCustom` for any
      // entry whose toolName is "ask".
      approvals.push({
        toolCallId: "ask",
        toolName: "ask",
        args: { message: v.message, options: v.options ?? [], allowCustom: v.allowCustom ?? false },
        riskLevel: "low",
        reason: v.message,
      });
    }
  }
  if (!approvals.length) return null;
  return { type: "interrupt", approvals };
}

async function* processStream(stream: AsyncIterable<any>, sessionId: string, signal?: AbortSignal): AsyncGenerator<StreamChunk> {
  let collected: BaseMessage[] | null = null;
  let errorCount = 0;
  const start = Date.now();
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

  for await (const chunk of stream) {
    if (signal?.aborted) return;
    const i = extractInterrupt(chunk) ?? (Array.isArray(chunk) ? extractInterrupt((chunk as any)[1]) : null);
    if (i) { yield i; return; }

    if (!Array.isArray(chunk)) continue;
    const [mode, data] = chunk as [string, any];

    if (mode === "messages" && data?.["0"]?.type === "ai") {
      const msg = data["0"];
      if (msg.id && msg.id !== lastAiId) {
        lastAiId = msg.id;
        yield { type: "message_start" };
      }
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      // String content: yield as a single text token (non-streaming full message)
      if (typeof msg.content === "string" && msg.content.length > 0) {
        yield { type: "token", content: msg.content };
      }
      for (const b of blocks) {
        if (b.thinking) yield { type: "thinking", content: b.thinking };
        if (b.text) yield { type: "token", content: b.text };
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
          yield { type: "tool_start", name: acc.name, toolCallId: tcId, input, argsText: acc.argsStr };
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
          yield { type: "tool_start", name: tc.name, toolCallId: tcId, input, argsText: JSON.stringify(input) };
        }
      }
    }

    if (mode === "values" && data) {
      if (data.phase && data.phase !== lastEmittedPhase) {
        lastEmittedPhase = data.phase;
        yield { type: "phase", phase: data.phase };
      }
      if (data.errors?.length) {
        errorCount += data.errors.length;
        yield { type: "error", errors: data.errors };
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
              yield { type: "tool_end", name: (m as any).name || "tool", toolCallId: tcId, output: content };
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
  return compiled.getState({ configurable: { thread_id: sessionId } });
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
export async function compactSession(sessionId: string, prompt?: string): Promise<string> {
  if (!compiled) return "Agent not initialized";

  const state = await compiled.getState({ configurable: { thread_id: sessionId } });
  const msgs: BaseMessage[] = (state?.values as any)?.messages ?? [];
  if (msgs.length < 4) return "History too short";

  const llm = await createLLM(false);
  const compacted = await compactMessages(msgs, prompt ?? DEFAULT_COMPACT_PROMPT, (m) => llm.invoke(m), 4, 2000);
  if (!compacted) return "Nothing to compact";

  await compiled.updateState(
    { configurable: { thread_id: sessionId } },
    { messages: compacted, errors: [] } as any,
  );

  log.info({ sessionId, before: msgs.length, after: compacted.length }, "Session compacted");
  return `Compacted. ${msgs.length} → ${compacted.length} messages`;
}

