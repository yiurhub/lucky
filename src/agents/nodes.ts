import { Command, interrupt, REMOVE_ALL_MESSAGES } from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, RemoveMessage, type BaseMessage } from "@langchain/core/messages";
import { DEFAULT_SESSION, type AgentStateType, type ToolApproval } from "./state.js";
import { tools, toolMeta } from "./tools.js";
import { getSessionPersona } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("graph");

const REMOVE_ALL_MSG = new RemoveMessage({ id: REMOVE_ALL_MESSAGES });

let _llm: any = null;
let _contextWindow = 64000;

/** Robust message type detection — works for both LangChain class instances and plain objects deserialized from SQLite JSON. */
function getMsgType(m: any): string | undefined {
  const type = m._getType?.();
  if (type) return type;
  // Plain objects from JSON deserialization (e.g. SqliteSaver cold load)
  if (m.lc === 1 && m.type === "constructor" && Array.isArray(m.id)) {
    const cls = m.id[m.id.length - 1];
    if (cls === "SystemMessage") return "system";
    if (cls === "HumanMessage") return "human";
    if (cls === "AIMessage" || cls === "AIMessageChunk") return "ai";
    if (cls === "ToolMessage") return "tool";
  }
  return undefined;
}

/** Reconstruct a message as a proper LangChain class instance.
 *  Cold-loaded checkpoints from SQLite produce plain objects without _getType(),
 *  which breaks LangChain's Anthropic message formatter. */
function rebuildMessage(m: any): BaseMessage {
  const type = getMsgType(m);
  // Already a proper instance with _getType()
  if (m._getType?.()) return m;
  // Extract kwargs from LangChain JSON serialization format
  const k = m.kwargs ?? {};
  const content = k.content ?? m.content ?? "";
  const id = k.id ?? m.id;
  const additional = k.additional_kwargs ?? m.additional_kwargs ?? {};
  const metadata = k.response_metadata ?? m.response_metadata ?? {};
  switch (type) {
    case "system": return new SystemMessage({ content, additional_kwargs: additional, response_metadata: metadata, id });
    case "human": return new HumanMessage({ content, additional_kwargs: additional, response_metadata: metadata, id });
    case "ai": return new AIMessage({ content, additional_kwargs: additional, response_metadata: metadata, id, tool_calls: k.tool_calls ?? m.tool_calls });
    case "tool": return new ToolMessage({ content, additional_kwargs: additional, response_metadata: metadata, id, tool_call_id: k.tool_call_id ?? m.tool_call_id ?? "" });
    default: return m as BaseMessage;
  }
}

export function setLLM(llm: any) { _llm = llm; }
export function setContextWindow(ctxWindow: number) { _contextWindow = ctxWindow; }


// ──────────────────────────────────────────────────
// Circuit breaker + retry with classification
// ──────────────────────────────────────────────────
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 500;
const LLM_TIMEOUT_MS = 120_000;
const CB_FAILURE_THRESHOLD = 5;
const CB_OPEN_TIMEOUT_MS = 30_000;

let cbFailures = 0;
let cbOpenedAt = 0;

class CircuitBreakerOpen extends Error {
  constructor() {
    super("Circuit breaker open — LLM temporarily unavailable");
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

async function llmInvoke(messages: BaseMessage[], config?: any) {
  // Circuit breaker check
  if (cbOpenedAt > 0) {
    if (Date.now() - cbOpenedAt < CB_OPEN_TIMEOUT_MS) {
      throw new CircuitBreakerOpen();
    }
    // Half-open: allow one probe
    log.info("Circuit breaker half-open — probing");
  }

  const llmWithTools = _llm.bindTools(tools);
  let lastErr: Error | null = null;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const promise = llmWithTools.invoke(messages, { timeout: LLM_TIMEOUT_MS, ...config });
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`LLM timeout after ${LLM_TIMEOUT_MS / 1000}s`)), LLM_TIMEOUT_MS + 5000),
      );
      const result = await Promise.race([promise, timeout]);
      // Success — reset breaker
      cbFailures = 0;
      cbOpenedAt = 0;
      return result;
    } catch (e: any) {
      lastErr = e;
      if (!isRetryable(e)) {
        log.warn({ err: e.message, attempt }, "LLM non-retryable error");
        throw e; // Don't count auth errors toward breaker
      }
      if (isRateLimit(e)) {
        // Rate limits count toward breaker
        cbFailures++;
        if (cbFailures >= CB_FAILURE_THRESHOLD) {
          cbOpenedAt = Date.now();
          log.error({ consecutiveFailures: cbFailures }, "Circuit breaker opened");
          throw new CircuitBreakerOpen();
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
  // All retries exhausted
  cbFailures++;
  if (cbFailures >= CB_FAILURE_THRESHOLD) {
    cbOpenedAt = Date.now();
    log.error({ consecutiveFailures: cbFailures }, "Circuit breaker opened after retries exhausted");
  }
  throw lastErr ?? new Error("LLM invoke failed");
}

// ──────────────────────────────────────────────────
// initSession
// ──────────────────────────────────────────────────
export async function initSession(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
  const sessionId = config?.configurable?.thread_id || state.sessionId || DEFAULT_SESSION;
  const personaId = getSessionPersona(sessionId) || "lucky";

  // Keep only the LAST SystemMessage (fresh one from runMessage).
  // Old ones from checkpoint are stale and may be broken.
  const nonSystem = state.messages.filter((m: any) => getMsgType(m) !== "system");
  const lastSystem = [...state.messages].reverse().find((m: any) => getMsgType(m) === "system");
  const cleanMsgs: BaseMessage[] = lastSystem ? [lastSystem, ...nonSystem] : nonSystem;
  // Reconstruct all messages as proper LangChain instances — cold-loaded SQLite
  // checkpoints produce plain objects without _getType(), which breaks the
  // Anthropic message formatter (_convertMessagesToAnthropicPayload).
  const rebuilt = cleanMsgs.map(rebuildMessage);

  // Always return rebuilt messages when anything was rebuilt, to ensure every
  // message reaching callModel has a working _getType() method.
  const needsRebuild = rebuilt.some((m, i) => m !== cleanMsgs[i]);
  if (state.messages.filter((m: any) => getMsgType(m) === "system").length > 1) {
    log.warn({ sessionId }, "Dropped stale SystemMessage(s)");
    return { sessionId, personaId, phase: "routing", messages: [REMOVE_ALL_MSG, ...rebuilt] };
  }

  // Even with a single SystemMessage, ensure it is first (handles plain objects from SQLite cold loads)
  if (lastSystem && state.messages.indexOf(lastSystem) !== 0) {
    log.warn({ sessionId }, "Reordering — SystemMessage was not first");
    return { sessionId, personaId, phase: "routing", messages: [REMOVE_ALL_MSG, ...rebuilt] };
  }

  // Always return rebuilt messages to fix plain objects from cold-loaded checkpoints
  if (needsRebuild) {
    log.info({ sessionId }, "Rebuilt messages from checkpoint plain objects");
    return { sessionId, personaId, phase: "routing", messages: [REMOVE_ALL_MSG, ...rebuilt] };
  }

  log.debug({ sessionId, personaId, msgCount: cleanMsgs.length }, "initSession");
  return { sessionId, personaId, phase: "routing" };
}

// ──────────────────────────────────────────────────
// routeIntent — caller-controlled routing via TaskContext.type
// ──────────────────────────────────────────────────
export function routeIntent(state: AgentStateType): Partial<AgentStateType> {
  return { phase: "executing" };
}

// ──────────────────────────────────────────────────
// callModel — retry, timeout, classification
// ──────────────────────────────────────────────────
export async function callModel(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
  const msgTypes = state.messages.map((m: any) => getMsgType(m) ?? "?");
  const firstIsSystem = getMsgType(state.messages[0]) === "system";
  log.info({ msgCount: state.messages.length, firstTypes: msgTypes.slice(0, 4), firstIsSystem, sessionId: state.sessionId }, "callModel messages");

  // Defensive: ensure exactly one SystemMessage at position 0, all instances rebuilt.
  // This is a belt-and-suspenders fix — initSession should already have done this,
  // but SqliteSaver cold-loads can produce plain objects without _getType().
  const nonSystem = state.messages.filter((m: any) => getMsgType(m) !== "system");
  const lastSystem = [...state.messages].reverse().find((m: any) => getMsgType(m) === "system");
  const clean = lastSystem ? [lastSystem, ...nonSystem] : nonSystem;
  const safeMessages = clean.map(rebuildMessage);
  const fixed = safeMessages.length !== state.messages.length ||
    safeMessages.some((m, i) => m !== (state.messages as BaseMessage[])[i]);
  if (fixed) {
    log.info({ sessionId: state.sessionId, before: msgTypes.slice(0, 4).join(","), after: safeMessages.slice(0, 4).map((m: any) => getMsgType(m) ?? "?").join(",") }, "callModel: MESSAGES FIXED");
  }

  let response: any;
  try {
    response = await llmInvoke(safeMessages as BaseMessage[], config);
    log.debug({ hasContent: !!response.content, contentType: typeof response.content, hasToolCalls: !!response.tool_calls?.length }, "callModel response");
  } catch (e: any) {
    const isBreaker = e.name === "CircuitBreakerOpen";
    if (isBreaker) log.error({ sessionId: state.sessionId }, "Circuit breaker open — LLM unavailable");
    else log.error({ err: e.message, sessionId: state.sessionId }, "callModel failed");
    return {
      errors: [{ node: "callModel", message: isBreaker ? "LLM temporarily unavailable (circuit breaker open)" : `LLM failed: ${e.message}`, timestamp: Date.now() }],
      phase: "done",
    };
  }

  const toolCalls = response.tool_calls;
  const pending: ToolApproval[] = [];
  if (toolCalls?.length) {
    for (const tc of toolCalls) {
      const meta = toolMeta[tc.name];
      if (meta?.requiresApproval) {
        pending.push({
          toolCallId: tc.id, toolName: tc.name, args: tc.args ?? {},
          riskLevel: meta.riskLevel ?? "medium",
          reason: `${tc.name} requires approval`,
        });
      }
    }
    log.debug({ toolCalls: toolCalls.map((t: any) => t.name), pending: pending.length }, "Tool calls detected");
  }

  return { messages: [response], pendingApprovals: pending };
}

export function afterCallModel(state: AgentStateType): string {
  const last = state.messages[state.messages.length - 1] as any;
  if (!last?.tool_calls?.length) return "reviewOutput";
  if (state.pendingApprovals?.length) return "approveTool";
  return "tools";
}

// ──────────────────────────────────────────────────
// approveTool
// ──────────────────────────────────────────────────
export function approveTool(state: AgentStateType): any {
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
    const rejections = approvals.map(a =>
      new ToolMessage({ content: `[Rejected]${resumed.feedback ? ` ${resumed.feedback}` : ""}`, tool_call_id: a.toolCallId }),
    );
    return new Command({ update: { pendingApprovals: [], messages: rejections }, goto: "callModel" });
  }

  log.info("Tool approved");
  return { pendingApprovals: [] };
}

export function afterApproveTool(state: AgentStateType): string {
  const last = state.messages[state.messages.length - 1] as any;
  if (last?.content?.startsWith?.("[Rejected")) return "callModel";
  return "tools";
}

// ──────────────────────────────────────────────────
// tools
// ──────────────────────────────────────────────────
export const toolNode = new ToolNode(tools);
export function afterTools(_state: AgentStateType): string { return "callModel"; }

// ──────────────────────────────────────────────────
// reviewOutput
// ──────────────────────────────────────────────────
export function reviewOutput(state: AgentStateType): Partial<AgentStateType> {
  const msgs = state.messages;
  const lastAi = [...msgs].reverse().find((m: any) => getMsgType(m) === "ai");

  if (!lastAi) {
    log.warn({ sessionId: state.sessionId }, "No AI response found");
    return { phase: "done", errors: [{ node: "reviewOutput", message: "No AI response", timestamp: Date.now() }] };
  }

  const totalChars = msgs.reduce((n, m) => n + String((m as any).content || "").length, 0);
  const threshold = Math.floor(_contextWindow * 0.75 * 4);
  const needsCompaction = totalChars > threshold;

  if (needsCompaction) {
    log.info({ totalChars, threshold }, "Context compaction needed");
  }

  return {
    phase: "reviewing",
    metadata: { ...state.metadata, totalChars, threshold, needsCompaction, reviewedAt: Date.now() },
  };
}

export function afterReview(state: AgentStateType): string {
  return state.metadata?.needsCompaction ? "compactContext" : "finalize";
}

// ──────────────────────────────────────────────────
// compactContext
// ──────────────────────────────────────────────────
export async function compactContext(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
  const msgs = state.messages;
  const recent = msgs.slice(-4);
  const older = msgs.slice(0, -4);
  if (older.length < 4) return { phase: "done" };

  // Filter out SystemMessages from older — they'd create duplicate system messages in the API call.
  // Also rebuild plain objects from checkpoint as proper instances.
  const olderNoSystem = older.filter((m: any) => getMsgType(m) !== "system").map(rebuildMessage);
  const summaryMsg: BaseMessage[] = [
    new SystemMessage("Summarize this conversation. Output only the summary. Keep under 500 words."),
    ...olderNoSystem,
    new HumanMessage("Summarize the above conversation."),
  ];

  try {
    const resp = await llmInvoke(summaryMsg, config);
    const summary = extractText(resp.content || "");
    const compacted: BaseMessage[] = [
      new SystemMessage(`[Conversation summary]\n${summary.slice(0, 2000)}`),
      ...recent,
    ];
    log.info({ before: msgs.length, after: compacted.length }, "Context compacted");
    return {
      messages: [REMOVE_ALL_MSG, ...compacted],
      metadata: { ...state.metadata, compactedAt: Date.now(), preCompactionCount: msgs.length },
    };
  } catch (e: any) {
    log.error({ err: e.message }, "Compaction failed");
    return {
      phase: "done",
      errors: [{ node: "compactContext", message: `Compaction failed: ${e.message}`, timestamp: Date.now() }],
    };
  }
}

// ──────────────────────────────────────────────────
// finalize
// ──────────────────────────────────────────────────
export function finalize(state: AgentStateType): Partial<AgentStateType> {
  if (state.errors?.length) {
    log.warn({ errors: state.errors.map(e => e.node) }, "Graph completed with errors");
  }
  log.debug({ phase: "done", msgCount: state.messages.length }, "Graph finalized");
  return { phase: "done", metadata: { ...state.metadata, finalizedAt: Date.now() } };
}

// ──────────────────────────────────────────────────
// shared helpers
// ──────────────────────────────────────────────────
export function extractText(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return String(content || "");
}
