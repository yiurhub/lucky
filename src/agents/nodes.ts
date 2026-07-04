import { Command, interrupt, REMOVE_ALL_MESSAGES, isGraphInterrupt, Overwrite } from "@langchain/langgraph";
import type { GraphError } from "./state.js";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, RemoveMessage, type BaseMessage } from "@langchain/core/messages";
import type { StructuredTool } from "@langchain/core/tools";
import { DEFAULT_SESSION, type AgentStateType, type ToolApproval } from "./state.js";
import { tools, toolMeta, InteractiveType } from "./tools.js";
import { getSessionPersona, loadConfig, getLuckyDir } from "@/config/index.js";
import { countTokens } from "./token-utils.js";
import { dispatch, EVENTS } from "@/services/events.js";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import logger from "@/utils/logger.js";

const log = logger("graph");

const REMOVE_ALL_MSG = new RemoveMessage({ id: REMOVE_ALL_MESSAGES });

// ── Message helpers (stateless, safe to keep module-level) ──

export function getMsgType(m: any): string | undefined {
  const type = m._getType?.();
  if (type) return type;
  if (m.lc === 1 && m.type === "constructor" && Array.isArray(m.id)) {
    const cls = m.id[m.id.length - 1];
    if (cls === "SystemMessage") return "system";
    if (cls === "HumanMessage") return "human";
    if (cls === "AIMessage" || cls === "AIMessageChunk") return "ai";
    if (cls === "ToolMessage") return "tool";
  }
  return undefined;
}

function rebuildMessage(m: any): BaseMessage {
  const type = getMsgType(m);
  if (m._getType?.()) return m;
  const k = m.kwargs ?? {};
  const content = k.content ?? m.content ?? "";
  const msgId = k.id;
  const additional = k.additional_kwargs ?? m.additional_kwargs ?? {};
  const metadata = k.response_metadata ?? m.response_metadata ?? {};
  switch (type) {
    case "system": return new SystemMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId });
    case "human": return new HumanMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId });
    case "ai": return new AIMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId, tool_calls: k.tool_calls ?? m.tool_calls, usage_metadata: k.usage_metadata ?? m.usage_metadata });
    case "tool": return new ToolMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId, tool_call_id: k.tool_call_id ?? m.tool_call_id ?? "" });
    default: return m as BaseMessage;
  }
}

export function extractText(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return String(content || "");
}

/** Drop media blocks (`image_url`, `input_audio`, `file`) from HumanMessages
 *  OTHER than the current turn before sending to the LLM. The provider's
 *  content moderation scores the full conversation context — having past
 *  images ride along every turn tends to flip borderline inputs into
 *  "sensitive" rejections (`messages[N]'s content[i] image is sensitive (1026)`).
 *  The current-turn message keeps its media untouched. Pure: returns a new
 *  array, original messages are not mutated. */
function stripMediaFromPriorHumanMessages(messages: BaseMessage[]): BaseMessage[] {
  return messages.map((m: any, i) => {
    if (i === messages.length - 1) return m;     // current turn — keep
    if (getMsgType(m) !== "human") return m;
    const c = m.content;
    if (!Array.isArray(c)) return m;
    const kept = c.filter((b: any) => b && b.type === "text");
    if (kept.length === c.length) return m;       // no media carried, no change
    return { ...m, content: kept };
  });
}

function ensureSystemFirst(msgs: BaseMessage[]): BaseMessage[] {
  const nonSystem = msgs.filter((m: any) => getMsgType(m) !== "system");
  const lastSystem = [...msgs].reverse().find((m: any) => getMsgType(m) === "system");
  const clean = lastSystem ? [lastSystem, ...nonSystem] : nonSystem;
  return clean.map(rebuildMessage);
}

/** Enforce the tool-call pairing invariant on a message list so the LLM
 *  provider never sees a malformed tool turn (Anthropic / OpenAI both
 *  reject these with error 2013, "tool call result does not follow tool
 *  call"). The invariant has two halves, and both must hold:
 *
 *    (1) Every ToolMessage's tool_call_id must match a tool_use some
 *        AIMessage declared. Orphan results — whose AI was sliced off by
 *        compaction — are dropped and purged from the checkpoint.
 *    (2) Every tool_use an AIMessage declared must be followed by
 *        exactly one ToolMessage. A missing result (compaction cut it
 *        away, or the approveTool reject path answered only part of a
 *        batch) leaves a dangling tool_use. We relocate an existing
 *        result to sit right behind its AI turn, or synthesize a stub
 *        when none exists. Duplicate results for the same id collapse to
 *        the first occurrence (a repeated tool_result trips 2013 too).
 *
 *  Tool-use ids are read from any of these (all authoritative — use
 *  whichever the message carries):
 *    - m.tool_calls[i].id              — canonical LangChain location
 *    - m.additional_kwargs.tool_calls — older Anthropic v0 format
 *    - m.content[] of {type:"tool_use"} — LangChain v1 output format
 *  Reading a content block also backfills m.tool_calls so downstream
 *  nodes (makeToolsNode, etc.) see a consistent shape.
 *
 *  Returns the repaired array plus RemoveMessage entries for dropped
 *  tool messages, so the caller can emit them in its state update —
 *  that purges the bad data from the persisted checkpoint, not just
 *  hides it from the LLM.
 *
 *  Exported so subgraphs (task/cron executors) apply the same repair —
 *  they invoke the LLM directly, bypassing callModel. */
export function sanitizeToolMessages(messages: BaseMessage[]): { messages: BaseMessage[]; removals: RemoveMessage[] } {
  const readToolCallId = (m: any) => m.tool_call_id ?? m.lc_kwargs?.tool_call_id ?? m.additional_kwargs?.tool_call_id;
  const msgId = (m: any) => m.id ?? m.lc_kwargs?.id;

  /** Tool-use ids an AIMessage declares. When tool_use blocks live in
   *  `m.content` (LangChain v1 output) but are missing from `m.tool_calls`,
   *  the backfill entries are returned alongside the ids — Pass 2 below
   *  applies them to a cloned AIMessage so we never mutate the persisted
   *  checkpoint in place (an in-place push would accumulate across turns). */
  const declaredIds = (m: any): { ids: string[]; backfill: Array<{ id: string; name: string; args: any }> } => {
    const ids: string[] = [];
    const push = (id?: string) => { if (id && !ids.includes(id)) ids.push(id); };
    for (const tc of m.tool_calls ?? []) push(tc?.id);
    for (const tc of m.additional_kwargs?.tool_calls ?? []) push(tc?.id);
    const backfill: Array<{ id: string; name: string; args: any }> = [];
    if (Array.isArray(m.content)) {
      const existingIds = new Set(ids);
      for (const block of m.content) {
        if ((block?.type === "tool_use" || block?.type === "server_tool_use") && block.id) {
          push(block.id);
          if (!existingIds.has(block.id)) {
            backfill.push({ id: block.id, name: block.name, args: block.input });
            existingIds.add(block.id);
          }
        }
      }
    }
    return { ids, backfill };
  };

  // Pass 1: collect every declared tool_use id, and index tool results by
  // id (first occurrence wins — later duplicates are dropped).
  const declaredByAnyAi = new Set<string>();
  const firstResult = new Map<string, any>();   // tool_call_id -> first ToolMessage
  const purgeMsgIds = new Set<string>();        // .id of tool messages to delete from checkpoint
  for (const m of messages as any[]) {
    const t = getMsgType(m);
    if (t === "ai") {
      for (const id of declaredIds(m).ids) declaredByAnyAi.add(id);
    } else if (t === "tool") {
      const tcId = readToolCallId(m);
      const id = msgId(m);
      if (!tcId || firstResult.has(tcId)) {
        // id-less result, or a duplicate of an id we already kept
        if (typeof id === "string") purgeMsgIds.add(id);
      } else {
        firstResult.set(tcId, m);
      }
    }
  }
  // Drop orphan results: first-occurrence results whose AI is gone.
  for (const [tcId, m] of [...firstResult]) {
    if (!declaredByAnyAi.has(tcId)) {
      firstResult.delete(tcId);
      const id = msgId(m);
      if (typeof id === "string") purgeMsgIds.add(id);
    }
  }

  // Pass 2: rebuild. Each AIMessage(tool_calls) is immediately followed by
  // one ToolMessage per declared id — relocated from anywhere in the list,
  // or a synthesized stub if the result is missing. AI messages whose
  // `tool_calls` were missing tool_use blocks in content get a fresh
  // clone with the merged list (so the original is not mutated across turns).
  const out: BaseMessage[] = [];
  for (const m of messages as any[]) {
    const t = getMsgType(m);
    if (t === "ai") {
      const { ids, backfill } = declaredIds(m);
      const aiMsg = backfill.length
        ? new AIMessage({
            content: m.content,
            id: m.id,
            additional_kwargs: m.additional_kwargs,
            response_metadata: m.response_metadata,
            tool_calls: [...(m.tool_calls ?? []), ...backfill],
          })
        : m;
      out.push(aiMsg);
      for (const tcId of ids) {
        const res = firstResult.get(tcId);
        if (res) out.push(res);
        else out.push(new ToolMessage({ content: "[tool result unavailable]", tool_call_id: tcId }));
      }
    } else if (t === "tool") {
      // handled by the AI branch (relocated) or dropped as orphan/duplicate
    } else {
      out.push(m);
    }
  }

  const removals = [...purgeMsgIds].map(id => new RemoveMessage({ id }));
  return { messages: out, removals };
}

export const DEFAULT_COMPACT_PROMPT = "Summarize the conversation concisely. Keep under 500 words.";

/** Estimate total tokens across a message list. Prefers the provider's
 *  own `usage_metadata.total_tokens` (returned by Anthropic / OpenAI
 *  on every assistant message) so the estimate is exact for turns the
 *  LLM has actually seen; falls back to `content.length / 3` for user
 *  / system / pre-existing messages (a more accurate CJK-aware ratio
 *  than the English-only "1 token = 4 chars" rule). */
export function estimateTokens(msgs: BaseMessage[]): number {
  // Prefer the provider's own `usage_metadata.total_tokens` — the only
  // authoritative token count. Fall back to the BPE encoder for
  // messages without metadata (system prompts, fresh human messages
  // that haven't been through a model yet, tool outputs).
  let total = 0;
  for (const m of msgs) {
    const um = (m as any).usage_metadata?.total_tokens;
    if (typeof um === 'number' && um > 0) total += um;
    else total += countTokens(extractText((m as any).content));
  }
  return total;
}

/** Anthropic prompt-cache markers. The LangChain Anthropic adapter
 *  scans message content for `cache_control` fields and emits the
 *  `anthropic-beta: prompt-caching-*` header automatically — no
 *  provider-specific code here, this stays generic. Caching is a
 *  prefix game: a marker on message N caches everything from the
 *  start of the conversation up to and including N. */
const CACHE_CONTROL_EPHEMERAL = { type: "ephemeral" } as const;

/** Return a CLONE of the message whose content carries a cache_control
 *  marker. We CLONE rather than mutate because the input messages are
 *  the graph state's persisted BaseMessage objects — mutating them
 *  in place corrupts the persisted state across graph iterations
 *  (turns the next call's `tool_calls` references into mismatched
 *  shapes, breaks the AIMessage's content serialisation, and
 *  accumulates garbage). */
function withCacheMarker(m: BaseMessage): BaseMessage {
  const raw = m as any;
  const cloned = { ...raw, additional_kwargs: { ...(raw.additional_kwargs ?? {}) } };
  if (Array.isArray(raw.content)) {
    cloned.content = [...raw.content, { type: "text", text: "", cache_control: CACHE_CONTROL_EPHEMERAL }];
  } else if (typeof raw.content === "string") {
    cloned.content = [{ type: "text", text: raw.content, cache_control: CACHE_CONTROL_EPHEMERAL }];
  } else {
    return m;
  }
  return cloned as BaseMessage;
}

/** Apply up to 2 cache breakpoints to the message list:
 *   1. End of system message — caches system prompt + tool defs.
 *   2. End of last human message — caches full conversation prefix
 *      up to and including the user's most recent input, so the
 *      entire prior conversation becomes reusable across calls.
 *  Anthropic caps breakpoints at 4; we use 2 to leave room for the
 *  renderer-side or future markers without re-plumbing this layer. */
export function applyCacheControl(messages: BaseMessage[]): BaseMessage[] {
  if (messages.length === 0) return messages;
  const out = [...messages];
  if (getMsgType(out[0]) === "system") out[0] = withCacheMarker(out[0]);
  for (let i = out.length - 1; i >= 1; i--) {
    if (getMsgType(out[i]) === "human") { out[i] = withCacheMarker(out[i]); break; }
  }
  return out;
}

/** Summarize `msgs` into a compacted array: one SystemMessage containing
 *  the summary followed by the most recent `keepRecent` messages. Caller
 *  supplies the summarization `prompt` verbatim and the `llmCall` function
 *  (the node's `llmInvoke` for in-graph use; a fresh `createLLM()` for CLI).
 *  `keepRecent` and `summaryMaxChars` come from `config.compaction` —
 *  no hardcoded numbers in this function.
 *  Returns null when there is nothing worth compacting. */
export async function compactMessages(
  msgs: BaseMessage[],
  prompt: string,
  llmCall: (messages: BaseMessage[]) => Promise<any>,
  keepRecent: number,
  summaryMaxChars: number,
): Promise<BaseMessage[] | null> {
  if (msgs.length <= keepRecent + 1) return null;
  const older = msgs.slice(0, -keepRecent);
  if (older.length < 1) return null;
  const olderClean = older.filter((m: any) => getMsgType(m) !== "system").map(rebuildMessage);
  const resp = await llmCall([new SystemMessage({ content: prompt, id: "__compaction_prompt__" }), ...olderClean]);
  const summary = extractText(resp.content || "").slice(0, summaryMaxChars);
  // Summary rides as a HumanMessage (the "flush_memories" pattern):
  //   - a SystemMessage would shadow the persona system prompt on the
  //     next ensureSystemFirst pass
  // a SystemMessage would shadow the persona system prompt on the next
  // ensureSystemFirst pass, and would shift the cache-stable prefix on
  // every compaction. As a HumanMessage it joins the conversation
  // stream — the LLM treats it as prior context the user surfaced.
  // Stable id so messagesStateReducer replaces a prior summary in place
  // instead of stacking one per compaction cycle.
  return [new HumanMessage({
    content: `[Earlier conversation summarized]\n\n${summary}`,
    id: "__compaction_summary__",
    additional_kwargs: { kind: "compaction_summary" } as any,
  }), ...msgs.slice(-keepRecent)];
}

// ── Circuit breaker (shared across all graph instances — same LLM backend) ──

const MAX_RETRIES = 3;
const BASE_DELAY_MS = 500;
const LLM_TIMEOUT_MS = 120_000;
const CB_FAILURE_THRESHOLD = 5;
const CB_OPEN_TIMEOUT_MS = 30_000;

let cbFailures = 0;
let cbOpenedAt = 0;
let lastBreakerReason = "";

class CircuitBreakerOpen extends Error {
  constructor(reason?: string) {
    super(reason ? `Circuit breaker open — ${reason}` : "Circuit breaker open — LLM temporarily unavailable");
    this.name = "CircuitBreakerOpen";
  }
}

function isRetryable(err: Error): boolean {
  const msg = err.message.toLowerCase();
  if (/401|403|auth|unauthorized|forbidden/i.test(msg)) return false;
  if (/400|invalid|bad request/i.test(msg) && !msg.includes("timeout")) return false;
  return true;
}

function isRateLimit(err: Error): boolean {
  return /429|rate limit|too many/i.test(err.message);
}

/** Detect "context window full" errors so the graph can route them
 *  to the auto-compaction branch instead of failing the turn. Covers
 *  Anthropic (`prompt is too long`, `maximum context length`) and
 *  OpenAI-style (`context_length_exceeded`, `reduce the length of the
 *  messages`) — anything that says the *context* itself is the limit,
 *  not a per-message size cap. */
function isContextOverflow(err: Error): boolean {
  const m = err.message.toLowerCase();
  return /context.{0,20}(length|window|too long|exceed)|prompt.{0,20}(too long|exceed)|maximum context|context_length_exceeded|reduce.{0,20}length.{0,20}messages/i.test(m);
}

/** Detect provider content-moderation rejections so the graph can surface
 *  a structured error instead of bubbling a 500. Matches Anthropic
 *  `messages[N]'s content[i] … is sensitive (1026)`, OpenAI-style
 *  `content_policy_violation` / `safety` / `refused`, and the generic
 *  `safety_violation` taxonomy. */
function isModeration(err: Error): boolean {
  const m = err.message.toLowerCase();
  return /sensitive|content_policy|safety|moderation|refused|safety_violation|\b1026\b/i.test(m);
}

/** Build all graph nodes with the LLM client and context budget captured
 *  in closures. One factory call → one compiled `StateGraph`; the LLM
 *  client is reused across turns (per-turn `bindTools` reads the live
 *  tools array, so MCP tools reconciled in the background are visible
 *  on the next call without recompiling).
 *
 *  @param llm           ChatOpenAI or ChatAnthropic instance. Cached at
 *                       graph-compile time so per-turn tool binding
 *                       doesn't rebuild the HTTP client.
 *  @param contextWindow Per-session token budget; drives the 95% compaction
 *                       trigger inside `compactContext`.
 *  @param maxTokens     Per-response output cap; 0 = use the model's
 *                       default.
 *  @returns             Object of node functions matching the StateGraph
 *                       topology (initSession → routeIntent → callModel
 *                       ⇄ approveTool ⇄ tools → reviewOutput →
 *                       compactContext | finalize). */
export interface GraphNodes {
  initSession: (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>>;
  routeIntent: (state: AgentStateType) => Partial<AgentStateType>;
  callModel: (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>>;
  afterCallModel: (state: AgentStateType) => string;
  approveTool: (state: AgentStateType) => any;
  afterApproveTool: (state: AgentStateType) => string;
  tools: (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>>;
  afterTools: (state: AgentStateType) => string;
  reviewOutput: (state: AgentStateType) => Partial<AgentStateType>;
  afterReview: (state: AgentStateType) => string;
  compactContext: (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>>;
  finalize: (state: AgentStateType) => Partial<AgentStateType>;
}

export function createNodes(llm: any, contextWindow: number, maxTokens = 0): GraphNodes {

  const _contextWindow = contextWindow;
  const _maxTokens = maxTokens;
  // Compact-config knobs read once at graph construction. The agent
  // doesn't re-read these per turn (one closure per compiled graph is
  // the unit — re-loading config here would race with concurrent
  // turns on the same compiled graph). Changing compaction knobs
  // requires `initAgent()` to re-compile, which the config hot-reload
  // already triggers.
  const _compaction = loadConfig().compaction;
  const _keepRecent = _compaction.keepRecent;
  const _summaryMaxChars = _compaction.summaryMaxChars;
  const _maxPasses = _compaction.maxPasses;

  async function llmInvoke(messages: BaseMessage[], config?: any) {
    if (cbOpenedAt > 0) {
      if (Date.now() - cbOpenedAt < CB_OPEN_TIMEOUT_MS) throw new CircuitBreakerOpen(lastBreakerReason);
      log.info("Circuit breaker half-open — probing");
      lastBreakerReason = "";
    }

    const passedTools: StructuredTool[] = (config?.configurable?.extraTools as StructuredTool[]) ?? [];
    // Re-read tools.json every call so toggles from the settings UI
    // take effect on the next turn without a graph recompile. The set
    // holds names explicitly disabled (absent key = enabled, matches
    // the route's "default true" semantics).
    let disabled = new Set<string>();
    try {
      const f = join(getLuckyDir(), "tools.json");
      if (existsSync(f)) {
        const parsed = JSON.parse(readFileSync(f, "utf-8")) as { enabled?: Record<string, boolean> };
        disabled = new Set(Object.entries(parsed.enabled ?? {}).filter(([, on]) => on === false).map(([n]) => n));
      }
    } catch { /* file missing or malformed → no opt-outs */ }
    const filtered = tools.filter((t) => !disabled.has(t.name));
    const allTools = passedTools.length > 0 ? [...filtered, ...passedTools] : filtered;
    const llmWithTools = llm.bindTools(allTools);
    let lastErr: Error | null = null;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const promise = llmWithTools.invoke(messages, { timeout: LLM_TIMEOUT_MS, ...config });
        const timeout = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`LLM timeout after ${LLM_TIMEOUT_MS / 1000}s`)), LLM_TIMEOUT_MS + 5000),
        );
        const result = await Promise.race([promise, timeout]);
        cbFailures = 0;
        cbOpenedAt = 0;
        lastBreakerReason = "";
        return result;
      } catch (e: any) {
        lastErr = e;
        if (!isRetryable(e)) {
          log.warn({ err: e.message, attempt }, "LLM non-retryable error");
          throw e;
        }
        if (isRateLimit(e)) {
          cbFailures++;
          if (cbFailures >= CB_FAILURE_THRESHOLD) {
            cbOpenedAt = Date.now();
            lastBreakerReason = e.message.slice(0, 200);
            log.error({ consecutiveFailures: cbFailures, reason: lastBreakerReason }, "Circuit breaker opened");
            throw new CircuitBreakerOpen(lastBreakerReason);
          }
          const delay = (e.headers?.["retry-after"] ? parseInt(e.headers["retry-after"]) * 1000 : 5000) + Math.random() * 1000;
          log.warn({ delay, attempt, cbFailures }, "LLM rate limited");
          if (attempt < MAX_RETRIES - 1) await new Promise(r => setTimeout(r, delay));
        } else if (attempt < MAX_RETRIES - 1) {
          const delay = BASE_DELAY_MS * Math.pow(2, attempt) + Math.random() * 300;
          log.warn({ err: e.message, attempt, delay }, "LLM retry");
          await new Promise(r => setTimeout(r, delay));
        }
      }
    }
    cbFailures++;
    if (cbFailures >= CB_FAILURE_THRESHOLD) {
      cbOpenedAt = Date.now();
      lastBreakerReason = (lastErr?.message ?? "").slice(0, 200);
      log.error({ consecutiveFailures: cbFailures, reason: lastBreakerReason }, "Circuit breaker opened after retries exhausted");
    }
    throw lastErr ?? new Error("LLM invoke failed");
  }

  // ── Node implementations ──

  async function initSession(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const sessionId = config?.configurable?.thread_id || state.sessionId || DEFAULT_SESSION;
    const personaId = getSessionPersona(sessionId) || "lucky";

    const rebuilt = ensureSystemFirst(state.messages as BaseMessage[]);

    const sysCount = state.messages.filter((m: any) => getMsgType(m) === "system").length;
    const needsRebuild = rebuilt.some((m, i) => m !== (state.messages as BaseMessage[])[i]);

    // Clear stale errors from prior turns so each new turn starts clean.
    const clearErrors = { errors: new Overwrite<GraphError[]>([]) as unknown as GraphError[] };

    // Only use REMOVE_ALL_MSG when messages actually need reconstruction (cold load).
    // Otherwise, callModel's belt-and-suspenders handles ordering — avoids replaying
    // old messages through the "messages" stream.
    if (needsRebuild) {
      log.info({ sessionId, sysCount, needsRebuild }, "initSession — rebuilding cold-loaded messages");
      return { sessionId, personaId, phase: "routing", messages: [REMOVE_ALL_MSG, ...rebuilt], ...clearErrors };
    }

    // Drop stale SystemMessages without clearing entire history.
    // Using RemoveMessage by ID avoids replaying all messages through the "messages" stream.
    if (sysCount > 1) {
      const latestSys = state.messages.reduce((latest: any, m: any) =>
        getMsgType(m) === "system" ? m : latest, null);
      const removals: any[] = [];
      for (const m of state.messages) {
        if (getMsgType(m) === "system" && m !== latestSys) {
          const msgId = (m as any).kwargs?.id ?? (m as any).id;
          if (typeof msgId === "string") removals.push(new RemoveMessage({ id: msgId }));
        }
      }
      if (removals.length > 0) {
        log.info({ sessionId, removed: removals.length }, "initSession — dropped stale SystemMessages");
        return { sessionId, personaId, phase: "routing", messages: removals as any, ...clearErrors };
      }
    }

    log.debug({ sessionId, personaId, msgCount: rebuilt.length }, "initSession");
    return { sessionId, personaId, phase: "routing", ...clearErrors };
  }

  function routeIntent(state: AgentStateType): Partial<AgentStateType> {
    return { phase: "executing" };
  }

  async function callModel(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const msgTypes = state.messages.map((m: any) => getMsgType(m) ?? "?");
    log.info({ msgCount: state.messages.length, firstTypes: msgTypes.slice(0, 4), firstIsSystem: getMsgType(state.messages[0]) === "system", sessionId: state.sessionId }, "callModel messages");

    // Defensive: ensure correct message ordering before LLM call
    const ordered = ensureSystemFirst(state.messages as BaseMessage[]);
    const aiMsgs = ordered.filter((m: any) => getMsgType(m) === "ai");
    if (aiMsgs.length) {
      const last = aiMsgs[aiMsgs.length - 1] as any;
      void last; // (was used by removed debug log)
    }
    // Drop orphaned ToolMessages from prior poisoned turns (Anthropic
    // error 2013 fires if any tool_result.tool_use_id has no matching
    // tool_use.id upstream). Returned removals are emitted in the state
    // update below so the checkpoint is purged on the next save.
    const { messages: safeMessages, removals: orphanRemovals } = sanitizeToolMessages(ordered);
    if (orphanRemovals.length) log.warn({ sessionId: state.sessionId, dropped: orphanRemovals.length }, "callModel: dropped orphan ToolMessages (2013 fix)");
    if (safeMessages.length !== state.messages.length || safeMessages.some((m, i) => m !== (state.messages as BaseMessage[])[i])) {
      log.info({ sessionId: state.sessionId, before: msgTypes.slice(0, 4).join(","), after: safeMessages.slice(0, 4).map((m: any) => getMsgType(m) ?? "?").join(",") }, "callModel: messages fixed");
    }

    // Defang prior turns' media so the provider's per-call moderation
    // only sees the *current* turn's image blocks — past multimodal
    // attachments otherwise pollute the safety filter and flip the
    // current request into a "sensitive" rejection (1026).
    const trimmedMessages = stripMediaFromPriorHumanMessages(safeMessages);
    if (trimmedMessages.some((m, i) => m !== safeMessages[i])) {
      log.debug({ sessionId: state.sessionId }, "callModel: stripped media from prior turns for moderation hygiene");
    }

    // Anthropic prompt caching: mark up to 2 cache breakpoints so the
    // stable prefix (system prompt + tools + early conversation) is
    // cached across turns. Cache hits cost 1/10 of normal input — for a
    // long-running session this is the single biggest cost saver.
    //   - Breakpoint 1: end of system message (caches system + tools)
    //   - Breakpoint 2: end of last human message (caches full prefix
    //     up to and including the user's most recent input)
    // The markers go through LangChain as content blocks; the Anthropic
    // adapter reads `cache_control` and emits the `anthropic-beta`
    // cache-control header automatically. No provider-specific code here.
    const cachedMessages = applyCacheControl(trimmedMessages);

    // Proactive compaction: trigger ONLY when the next call would
    // overflow. The check is `current + max_output > window` — no
    // hardcoded percentage, no safety margin to invent. A small
    // conversation that fits under the window with the model's full
    // output budget never triggers; a 999k-token conversation on a
    // 1M-window model triggers because the next response can't fit.
    // The model config is the source of truth for both numbers.
    const inputTokens = estimateTokens(trimmedMessages);
    if (inputTokens + _maxTokens > _contextWindow) {
      log.info({ sessionId: state.sessionId, inputTokens, maxOutput: _maxTokens, window: _contextWindow, deficit: inputTokens + _maxTokens - _contextWindow }, "proactive compaction: next call would overflow");
      return { phase: "executing", metadata: { ...state.metadata, needsCompaction: true } };
    }

    // compactContext writes its summary into metadata rather than into
    // the messages list (a SystemMessage would shadow the persona /
    // knowledge / skills system prompt). When we get here from a
    // Command.goto following compaction, prepend the summary as a
    // *temporary* SystemMessage for this one LLM call only, then clear
    // the metadata field so the next callModel invocation doesn't
    // double-inject it.
    //
    // Memory recall follows the same one-shot pattern: compute it from
    // the latest human message right here, prepend as a temporary
    // SystemMessage, and never write it into the persisted state.
    // Embedding memory in buildSystemPrompt would (a) bloat the
    // checkpoint's stable system message, and (b) let it accumulate
    // across turns under messagesStateReducer. Inserted AFTER
    // cachedMessages[0] so the cache marker stays on the stable prefix.
    const pendingSummary = state.metadata?.compactionSummary;
    const memoryMessages: BaseMessage[] = [];
    // Memory recall is best-effort and degrades silently on failure —
    // never block the LLM call on a mem0 roundtrip. The system prompt
    // already carries long-term context; this is just-in-time retrieval
    // for the current turn's topic.
    try {
      const { buildMemoryContext } = await import("@/services/providers/mem0-provider.js");
      const lastHuman = [...state.messages].reverse().find((m: any) => getMsgType(m) === "human");
      const memoryQuery = lastHuman ? extractText(lastHuman.content) : "";
      if (memoryQuery) {
        const block = await buildMemoryContext(state.sessionId, memoryQuery, 3);
        if (block) memoryMessages.push(new SystemMessage(block));
      }
    } catch { /* memory is best-effort — degrade silently */ }
    // Compaction summary goes in as a HumanMessage (matching the
    // flush_memories pattern) — NOT a SystemMessage. Reasons:
    //   - The system prompt prefix stays byte-identical across the whole
    //     conversation, so Anthropic prompt caching hits on every call.
    //     A SystemMessage would shift the prefix and bust the cache.
    //   - ensureSystemFirst drops all but the last SystemMessage, so a
    //     SystemMessage injection here would either shadow the persona
    //     system prompt or get dropped next turn.
    //   - As a HumanMessage the summary rides the conversation stream
    //     like any other turn — the LLM treats it as prior context the
    //     user surfaced, which is the semantic we want anyway.
    // Skip if the summary is already in `cachedMessages` (the persisted
    // state carries it after compactMessages wrote it). Pending-in-metadata
    // is the cold-start case where we crash before commit; even there
    // a second injection is harmless but wasteful.
    const summaryAlreadyInState = (cachedMessages as any[]).some(
      (m) => m?.id === "__compaction_summary__" || m?.kwargs?.id === "__compaction_summary__",
    );
    const summaryMessages = pendingSummary && !summaryAlreadyInState
      ? [new HumanMessage({
          content: `[Earlier conversation summarized]\n\n${pendingSummary}`,
          id: "__compaction_summary__",
          additional_kwargs: { kind: "compaction_summary" } as any,
        })]
      : [];
    const head = cachedMessages.length > 0 ? [cachedMessages[0]] : [];
    const tail = cachedMessages.length > 1 ? cachedMessages.slice(1) : [];
    const messagesForLLM = [...head, ...memoryMessages, ...summaryMessages, ...tail];

    let response: any;
    try {
      response = await llmInvoke(messagesForLLM, config);
      log.debug({ hasContent: !!response.content, contentType: typeof response.content, hasToolCalls: !!response.tool_calls?.length }, "callModel response");
    } catch (e: any) {
      // Context overflow → force the reviewOutput path to compact on the
      // NEXT iteration instead of failing the turn. Without this the user
      // sees a hard "context too long" error and has no way out; routing
      // the failure into the compaction branch turns the failure into a
      // self-healing retry.
      if (isContextOverflow(e)) {
        log.warn({ sessionId: state.sessionId, err: e.message }, "context overflow — routing to compactContext");
        return { phase: "executing", metadata: { ...state.metadata, needsCompaction: true }, errors: [{ node: "callModel", message: "context overflow — compacting", timestamp: Date.now() }] };
      }
      if (isModeration(e)) {
        log.warn({ sessionId: state.sessionId, err: e.message.slice(0, 200) }, "callModel: moderation rejection");
        return {
          errors: [{
            node: "callModel",
            message: "Content moderation rejected the request. Try without images or switch providers.",
            timestamp: Date.now(),
            code: "moderation",
          }],
          phase: "done",
        };
      }
      const isBreaker = e.name === "CircuitBreakerOpen";
      if (isBreaker) log.error({ sessionId: state.sessionId }, "Circuit breaker open — LLM unavailable");
      else log.error({ err: e.message, sessionId: state.sessionId }, "callModel failed");
      return {
        errors: [{ node: "callModel", message: isBreaker ? "LLM temporarily unavailable (circuit breaker open)" : `LLM failed: ${e.message}`, timestamp: Date.now() }],
        phase: "done",
      };
    }

    const unattended = config?.configurable?.unattended;
    const toolCalls = response.tool_calls;

    // No file-side usage log. The AI response carries the provider's
    // `usage_metadata` (real token counts) and we stamped the wall-
    // clock time on `additional_kwargs.createdAt` above; the per-day
    // aggregator reads these directly from the LangGraph checkpoint.
    // No JSONL file, no recordUsage sidecar — single source of truth.

    const pending: ToolApproval[] = [];
    if (toolCalls?.length && !unattended) {
      for (const tc of toolCalls) {
        const meta = toolMeta[tc.name];
        if (meta?.interactive === InteractiveType.ToolApproval) {
          pending.push({
            toolCallId: tc.id, toolName: tc.name, args: tc.args ?? {},
            riskLevel: meta.riskLevel ?? "medium",
            reason: `${tc.name} requires approval`,
          });
        }
      }
      log.debug({ toolCalls: toolCalls.map((t: any) => t.name), pending: pending.length }, "Tool calls detected");
    }

    // Stamp the AI response with a wall-clock timestamp so the
    // per-day usage aggregation has a real date to bucket on.
    // `runMessage` already stamps the user's HumanMessage; this is
    // the symmetric stamp for the AI's reply. No file log — the
    // checkpoint's persistence is the source of truth.
    if (response && typeof response === 'object') {
      const raw = response as any;
      if (!raw.additional_kwargs || typeof raw.additional_kwargs !== 'object') raw.additional_kwargs = {};
      if (typeof raw.additional_kwargs.createdAt !== 'number') raw.additional_kwargs.createdAt = Date.now();
    }

    return {
      messages: [...orphanRemovals, response],
      pendingApprovals: pending,
      // Consume the one-shot summary we just prepended — the next
      // callModel invocation (next user turn, or the resume of the
      // current tool-call chain) should not double-inject.
      metadata: pendingSummary ? { ...state.metadata, compactionSummary: undefined } : state.metadata,
    };
  }

  function afterCallModel(state: AgentStateType): string {
    // Overflow path: route straight to reviewOutput → compactContext so
    // the LLM is never asked to compress itself (it doesn't have the
    // tools to do it, and the user's prompt is the only signal it can
    // fall back on — which is the regression we're fixing).
    if (state.metadata?.needsCompaction) return "reviewOutput";
    const last = state.messages[state.messages.length - 1] as any;
    if (!last?.tool_calls?.length) return "reviewOutput";
    if (state.pendingApprovals?.length) return "approveTool";
    return "tools";
  }

  function approveTool(state: AgentStateType): any {
    const approvals = state.pendingApprovals ?? [];
    if (!approvals.length) return { pendingApprovals: [] };

    log.info({ approvals: approvals.map(a => a.toolName) }, "Interrupt - awaiting human approval");

    const resumed = interrupt({
      type: "tool_approval",
      approvals: approvals.map(a => ({
        toolCallId: a.toolCallId, toolName: a.toolName, args: a.args, riskLevel: a.riskLevel, reason: a.reason,
      })),
    }) as { approved?: boolean; feedback?: string } | undefined;

    if (resumed?.approved === false) {
      log.info({ feedback: resumed.feedback }, "Tool rejected by user");
      // A rejection aborts the ENTIRE tool batch, not just the interactive
      // calls. When the triggering AIMessage mixed approval-required and
      // plain tools, the plain ones still declared a tool_use with no
      // result — which Anthropic rejects as 2013 ("tool call result does
      // not follow tool call"). Answer every tool_call in the batch:
      // "[Rejected]" for the interactive ones the user refused, "[Skipped]"
      // for the rest of the aborted batch. Ids are backfilled in place so
      // a synthesized id matches the AIMessage's tool_use.
      const suffix = resumed.feedback ? ` ${resumed.feedback}` : "";
      const interactiveIds = new Set(approvals.map(a => a.toolCallId));
      const lastAi = [...state.messages].reverse().find((m: any) => getMsgType(m) === "ai") as any;
      const batchCalls: any[] = lastAi?.tool_calls ?? [];
      const rejections: ToolMessage[] = (batchCalls.length ? batchCalls : approvals).map((tc: any) => {
        const id = tc.id ?? tc.toolCallId ?? (tc.id = `tc_${crypto.randomUUID()}`);
        return new ToolMessage({
          content: interactiveIds.has(id) ? `[Rejected]${suffix}` : `[Skipped]${suffix}`,
          tool_call_id: id,
        });
      });
      return new Command({ update: { pendingApprovals: [], messages: rejections, metadata: { toolRejected: true } }, goto: "callModel" });
    }

    log.info("Tool approved");
    return { pendingApprovals: [] };
  }

  function afterApproveTool(state: AgentStateType): string {
    // Check state flag instead of fragile string matching on message content
    if (state.metadata?.toolRejected) return "callModel";
    return "tools";
  }

  function afterTools(_state: AgentStateType): string { return "callModel"; }

  function reviewOutput(state: AgentStateType): Partial<AgentStateType> {
    const msgs = state.messages;
    const lastAi = [...msgs].reverse().find((m: any) => getMsgType(m) === "ai");

    if (!lastAi) {
      log.warn({ sessionId: state.sessionId }, "No AI response found");
      return { phase: "done", errors: [{ node: "reviewOutput", message: "No AI response", timestamp: Date.now() }] };
    }

    const totalTokens = estimateTokens(msgs as BaseMessage[]);
    // Configurable trigger: defaults to 0.50 (was 0.95 in earlier builds)
    // so the system-prompt prefix stays cache-hot more often. loadConfig
    // is the cached singleton so this is effectively free.
    const cfg = loadConfig();
    const threshold = Math.floor(_contextWindow * cfg.compaction.threshold);
    // Overflow-path from callModel always wins — that path means the LLM
    // just rejected our context; we MUST compact, even if our local
    // estimate says we're under the configured threshold.
    const needsCompaction = state.metadata?.needsCompaction || totalTokens > threshold;

    if (needsCompaction) {
      log.info({ totalTokens, threshold, ratio: cfg.compaction.threshold, overflow: state.metadata?.needsCompaction }, "Context compaction needed");
    }

    return {
      phase: "reviewing",
      metadata: { ...state.metadata, totalTokens, threshold, needsCompaction, reviewedAt: Date.now() },
    };
  }

  function afterReview(state: AgentStateType): string {
    return state.metadata?.needsCompaction ? "compactContext" : "finalize";
  }

  async function compactContext(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const configured = config?.configurable?.compactPrompt;
    const prompt = typeof configured === "string" && configured.length > 0
      ? configured
      : DEFAULT_COMPACT_PROMPT;

    const currentTokens = estimateTokens(state.messages as BaseMessage[]);
    try {
      const { firePreCompress } = await import("@/services/providers/memory-provider-hooks.js");
      void firePreCompress({ sessionId: state.sessionId }, currentTokens, _contextWindow);
    } catch {}

    // Multi-pass compaction with a fallback path. Pass 1 calls the
    // LLM to summarise the older messages; if the resulting array
    // would STILL overflow when we resume the next turn (e.g.
    // huge system prompt), we loop, summarising more aggressively.
    // Final fallback: if the LLM summary itself fails, we drop the
    // oldest messages outright — losing history is strictly better
    // than failing the whole turn.
    let messages = state.messages as BaseMessage[];
    let summary = "";
    for (let pass = 1; pass <= _maxPasses; pass++) {
      const inputTokens = estimateTokens(messages);
      if (inputTokens + _maxTokens <= _contextWindow) {
        if (pass > 1) log.info({ pass, inputTokens, window: _contextWindow }, "compaction converged");
        break;
      }
      log.info({ sessionId: state.sessionId, pass, inputTokens, window: _contextWindow, keepRecent: _keepRecent }, "compact pass");
      const olderOnly = messages.slice(0, -_keepRecent);
      if (olderOnly.length === 0) {
        log.warn({ sessionId: state.sessionId }, "compaction: nothing older to drop");
        break;
      }
      try {
        const resp = await llmInvoke([new SystemMessage(prompt), ...olderOnly.map(rebuildMessage)]);
        summary = extractText(resp.content || "").slice(0, _summaryMaxChars);
        messages = messages.slice(-_keepRecent);
      } catch (e: any) {
        // Fallback: drop the oldest messages instead of failing the
        // turn. The summary attempt failed (likely the LLM itself
        // was already over the limit on the summary call), so we
        // degrade to truncation and surface that in the summary text
        // so the LLM knows the earlier context was lost.
        log.warn({ err: e.message }, "LLM summary failed — falling back to truncation");
        summary = "[Earlier context truncated to fit the model window; only the most recent turns remain below.]";
        messages = messages.slice(-_keepRecent);
        break;
      }
    }
    if (!summary) summary = "[No prior conversation summary available.]";

    log.info({ before: state.messages.length, after: messages.length }, "Context compacted");
    // Push a compact event so the live2d frontend (and any other
    // bus listener) can refresh its usage display. ws-events.ts
    // auto-bridges bus.onAny to the WebSocket — no extra plumbing.
    dispatch(EVENTS.COMPACTION_DONE, { sessionId: state.sessionId, before: state.messages.length, after: messages.length });
    // Summary goes to metadata, NOT into the messages list — writing
    // it as SystemMessage would shadow the persona / knowledge /
    // skills / memory system prompt (ensureSystemFirst keeps only the
    // last SystemMessage). callModel reads metadata.compactionSummary
    // on its next invocation, prepends it as a *temporary* SystemMessage
    // for that one LLM call, then clears it.
    return new Command({
      update: {
        messages: [REMOVE_ALL_MSG, ...messages],
        metadata: {
          ...state.metadata,
          needsCompaction: false,
          compactionSummary: summary,
          compactionSummaryAt: Date.now(),
          preCompactionCount: state.messages.length,
        },
      },
      // Resume the current turn — callModel re-runs with the summary
      // prepended, so a tool-call chain that triggered compaction keeps
      // going without waiting for a fresh user message.
      goto: "callModel",
    }) as Partial<AgentStateType>;
  }

  function finalize(state: AgentStateType): Partial<AgentStateType> {
    if (state.errors?.length) {
      log.warn({ errors: state.errors.map(e => e.node) }, "Graph completed with errors");
    }
    log.debug({ phase: "done", msgCount: state.messages.length }, "Graph finalized");
    return { phase: "done", metadata: { ...state.metadata, needsCompaction: false, finalizedAt: Date.now() } };
  }

  return {
    initSession,
    routeIntent,
    callModel,
    afterCallModel,
    approveTool,
    afterApproveTool,
    tools: makeToolsNode(),
    afterTools,
    reviewOutput,
    afterReview,
    compactContext,
    finalize,
  };
}

/** Build the `tools` graph node — walks the last AIMessage's `tool_calls`
 *  and executes each against the union of builtins + per-call passed
 *  tools (read from `configurable.extraTools`, so callers can inject
 *  tools without re-compiling the graph). Passed tools are wrapped
 *  passthroughs whose bodies return a stub — the real effect happens
 *  client-side via SSE `tool_start`. Unknown tool names get a
 *  "not available" message so the LLM can self-correct.
 *
 *  Interactive tools call `interrupt()` to pause for approval; the
 *  resume path picks the payload up via the graph's `Command({resume})`
 *  and continues with a real `ToolMessage` either way.
 *
 *  @returns LangGraph node function `(state, config?) => state-update`. */
export function makeToolsNode(): (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>> {
  // Tool bodies that call `interrupt()` (e.g. ask tool) need that
  // exception to propagate up to the graph so LangGraph can pause and
  // wait for a resume. Catching it here as a generic error would turn
  // the interrupt into a "tool failed" ToolMessage and the agent would
  // loop forever — that was the bug behind "ask tool keeps failing".
  return async function runTools(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const extraTools: StructuredTool[] = (config?.configurable?.extraTools as StructuredTool[]) ?? [];
    const toolMap = new Map<string, StructuredTool>();
    for (const t of tools) toolMap.set(t.name, t);
    for (const t of extraTools) toolMap.set(t.name, t);
    const last = state.messages[state.messages.length - 1] as any;
    const calls: Array<{ name: string; id?: string; args?: any }> = last?.tool_calls ?? [];
    // No tool calls declared → nothing to execute; the graph advances to reviewOutput.
    if (calls.length === 0) return { messages: [] };
    const messages: ToolMessage[] = [];
    for (const call of calls) {
      const tool = toolMap.get(call.name);
      // Always provide a non-empty tool_call_id — Anthropic rejects
      // tool results that don't reference a prior tool_use (error 2013:
      // "tool call result does not follow tool call"). When the AIMessage
      // arrives without an id (some proxies, or non-streaming responses
      // that lost it), fall back to a stable synthetic id so the LLM
      // can still match the result to a request.
      const toolCallId = call.id || (call.id = `tc_${crypto.randomUUID()}`);
      try {
        let output: string;
        if (tool) {
          const result = await tool.invoke(call.args ?? {}, config);
          output = typeof result === "string" ? result : JSON.stringify(result);
        } else {
          output = `Tool "${call.name}" not available.`;
        }
        messages.push(new ToolMessage({ content: output, tool_call_id: toolCallId }));
      } catch (e: any) {
        if (isGraphInterrupt(e)) throw e;
        messages.push(new ToolMessage({ content: `Error: ${e.message}`, tool_call_id: toolCallId }));
      }
    }
    return { messages };
  };
}
