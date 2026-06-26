import { Command, interrupt, REMOVE_ALL_MESSAGES, isGraphInterrupt, Overwrite } from "@langchain/langgraph";
import type { GraphError } from "./state.js";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, RemoveMessage, type BaseMessage } from "@langchain/core/messages";
import type { StructuredTool } from "@langchain/core/tools";
import { DEFAULT_SESSION, type AgentStateType, type ToolApproval } from "./state.js";
import { tools, toolMeta, InteractiveType } from "./tools.js";
import { getSessionPersona } from "@/config/index.js";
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
    case "ai": return new AIMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId, tool_calls: k.tool_calls ?? m.tool_calls });
    case "tool": return new ToolMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId, tool_call_id: k.tool_call_id ?? m.tool_call_id ?? "" });
    default: return m as BaseMessage;
  }
}

export function extractText(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return String(content || "");
}

function ensureSystemFirst(msgs: BaseMessage[]): BaseMessage[] {
  const nonSystem = msgs.filter((m: any) => getMsgType(m) !== "system");
  const lastSystem = [...msgs].reverse().find((m: any) => getMsgType(m) === "system");
  const clean = lastSystem ? [lastSystem, ...nonSystem] : nonSystem;
  return clean.map(rebuildMessage);
}

export const DEFAULT_COMPACT_PROMPT = "Summarize the conversation concisely. Keep under 500 words.";

/** Summarize `msgs` into a compacted array: one SystemMessage containing
 *  the summary followed by the most recent `keepRecent` messages. Caller
 *  supplies the summarization `prompt` verbatim and the `llmCall` function
 *  (the node's `llmInvoke` for in-graph use; a fresh `createLLM()` for CLI).
 *  Returns null when there is nothing worth compacting. */
export async function compactMessages(
  msgs: BaseMessage[],
  prompt: string,
  llmCall: (messages: BaseMessage[]) => Promise<any>,
  keepRecent = 4,
): Promise<BaseMessage[] | null> {
  const older = msgs.slice(0, -keepRecent);
  if (older.length < 4) return null;
  const olderClean = older.filter((m: any) => getMsgType(m) !== "system").map(rebuildMessage);
  const resp = await llmCall([new SystemMessage(prompt), ...olderClean]);
  const summary = extractText(resp.content || "").slice(0, 2000);
  return [new SystemMessage(summary), ...msgs.slice(-keepRecent)];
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

// ── Factory: creates all node functions with LLM + contextWindow captured in closures ──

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

export function createNodes(llm: any, contextWindow: number): GraphNodes {
  const _contextWindow = contextWindow;

  async function llmInvoke(messages: BaseMessage[], config?: any) {
    if (cbOpenedAt > 0) {
      if (Date.now() - cbOpenedAt < CB_OPEN_TIMEOUT_MS) throw new CircuitBreakerOpen(lastBreakerReason);
      log.info("Circuit breaker half-open — probing");
      lastBreakerReason = "";
    }

    const passedTools: StructuredTool[] = (config?.configurable?.extraTools as StructuredTool[]) ?? [];
    const allTools = passedTools.length > 0 ? [...tools, ...passedTools] : tools;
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
    const safeMessages = ensureSystemFirst(state.messages as BaseMessage[]);
    if (safeMessages.length !== state.messages.length || safeMessages.some((m, i) => m !== (state.messages as BaseMessage[])[i])) {
      log.info({ sessionId: state.sessionId, before: msgTypes.slice(0, 4).join(","), after: safeMessages.slice(0, 4).map((m: any) => getMsgType(m) ?? "?").join(",") }, "callModel: messages fixed");
    }

    let response: any;
    try {
      response = await llmInvoke(safeMessages, config);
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

    const unattended = config?.configurable?.unattended;
    const toolCalls = response.tool_calls;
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

    return { messages: [response], pendingApprovals: pending };
  }

  function afterCallModel(state: AgentStateType): string {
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
      const rejections = approvals.map(a =>
        new ToolMessage({ content: `[Rejected]${resumed.feedback ? ` ${resumed.feedback}` : ""}`, tool_call_id: a.toolCallId }),
      );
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

  function afterReview(state: AgentStateType): string {
    return state.metadata?.needsCompaction ? "compactContext" : "finalize";
  }

  async function compactContext(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const configured = config?.configurable?.compactPrompt;
    const prompt = typeof configured === "string" && configured.length > 0
      ? configured
      : DEFAULT_COMPACT_PROMPT;

    try {
      const compacted = await compactMessages(state.messages, prompt, (m) => llmInvoke(m, config));
      if (!compacted) return { phase: "done" };
      log.info({ before: state.messages.length, after: compacted.length }, "Context compacted");
      return {
        messages: [REMOVE_ALL_MSG, ...compacted],
        metadata: { ...state.metadata, compactedAt: Date.now(), preCompactionCount: state.messages.length },
      };
    } catch (e: any) {
      log.error({ err: e.message }, "Compaction failed");
      return {
        phase: "done",
        errors: [{ node: "compactContext", message: `Compaction failed: ${e.message}`, timestamp: Date.now() }],
      };
    }
  }

  function finalize(state: AgentStateType): Partial<AgentStateType> {
    if (state.errors?.length) {
      log.warn({ errors: state.errors.map(e => e.node) }, "Graph completed with errors");
    }
    log.debug({ phase: "done", msgCount: state.messages.length }, "Graph finalized");
    return { phase: "done", metadata: { ...state.metadata, finalizedAt: Date.now() } };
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

// Custom tools node factory. Walks the last AIMessage's tool_calls and
// executes each against the union of builtins + per-call passed tools
// (read from configurable.extraTools so callers can inject tools without
// re-compiling the graph). Passed tools are wrapped passthroughs whose
// bodies return a stub — the real effect happens client-side via SSE
// tool_start. Unknown tool names get a "not available" message so the LLM
// can self-correct.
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
    if (calls.length === 0) return { messages: [] };
    const messages: ToolMessage[] = [];
    for (const call of calls) {
      const tool = toolMap.get(call.name);
      try {
        let output: string;
        if (tool) {
          const result = await tool.invoke(call.args ?? {}, config);
          output = typeof result === "string" ? result : JSON.stringify(result);
        } else {
          output = `Tool "${call.name}" not available.`;
        }
        messages.push(new ToolMessage({ content: output, tool_call_id: call.id ?? "" }));
      } catch (e: any) {
        // GraphInterrupt (the ask tool and any other interrupt-bearing
        // tool) must bubble up so LangGraph can pause the run.
        if (isGraphInterrupt(e)) throw e;
        messages.push(new ToolMessage({ content: `Error: ${e.message}`, tool_call_id: call.id ?? "" }));
      }
    }
    return { messages };
  };
}
