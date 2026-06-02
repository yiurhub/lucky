import { AIMessage, HumanMessage, SystemMessage, trimMessages, type BaseMessage } from "@langchain/core/messages";
import { RunnableConfig } from "@langchain/core/runnables";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { INTERRUPT, isInterrupted, Command } from "@langchain/langgraph";
import { loadConfig, getProviderConfig, getModelConfig, getSessionPersona } from "@/config/index.js";
import { toolNames } from "./tools.js";
import { buildPersonaPrompt } from "@/services/persona.js";
import { getSession, createSession } from "@/services/session.js";
import { buildMemoryContext } from "@/services/memory.js";
import { compileGraph } from "./graph.js";
import { extractText } from "./nodes.js";
import { DEFAULT_SESSION } from "./state.js";
import logger from "@/utils/logger.js";

const log = logger("agent");

// ── Compiled graphs ──
let compiled: ReturnType<typeof compileGraph> | null = null;
let compiledStreaming: ReturnType<typeof compileGraph> | null = null;
let skillsPrompt = "";
let knowledgeContext = "";
let initialized = false;

// ── LLM factory ──
function createLLM(streaming: boolean, sessionId?: string) {
  const config = loadConfig();
  let modelId = config.defaults?.model?.primary || "";
  if (sessionId) {
    const s = getSession(sessionId);
    if (s?.config?.model) modelId = s.config.model;
  }
  const modelInfo = getModelConfig(modelId);
  const provider = getProviderConfig(modelInfo!.provider);
  const baseConfig = { configuration: { baseURL: provider!.baseUrl }, timeout: 120_000 };
  if (provider!.api.startsWith("openai") || provider!.api === "ollama") {
    return new ChatOpenAI({ apiKey: provider!.apiKey || "not-needed", model: modelInfo!.model.id, ...baseConfig, streaming });
  }
  return new ChatAnthropic({ apiKey: provider!.apiKey, model: modelInfo!.model.id, clientOptions: { baseURL: provider!.baseUrl }, streaming, ...baseConfig } as any);
}

// ── Init ──
export async function initAgent(): Promise<void> {
  if (initialized) return;
  const config = loadConfig();
  if (!getModelConfig(config.defaults?.model?.primary || "")) {
    log.warn("No model config — agent not initialized");
    return;
  }

  try { const { getAllSkillsPrompt } = await import("@/services/skill.js"); skillsPrompt = await getAllSkillsPrompt(); } catch {}
  try { const { loadKnowledgeContext } = await import("@/services/knowledge.js"); knowledgeContext = loadKnowledgeContext(); } catch {}

  const modelId = config.defaults?.model?.primary || "";
  const ctxWindow = getModelConfig(modelId)?.model?.contextWindow ?? 64000;

  compiled = compileGraph(createLLM(false), knowledgeContext, skillsPrompt, ctxWindow);
  compiledStreaming = compileGraph(createLLM(true), knowledgeContext, skillsPrompt, ctxWindow);
  initialized = true;

  log.info({ model: modelId, tools: toolNames, ctxWindow }, "Agent initialized");
}

// ── Helpers ──
function ensureSession(sid: string) { if (!getSession(sid)) createSession(sid); }

// ── Types ──
export interface InvokeOptions {
  sessionId: string;
  streaming?: boolean;
  resume?: { approved: boolean; feedback?: string };
  task?: { name: string; description: string };
  tools?: Array<{ type: string; function?: any; name?: string; description?: string; input_schema?: any }>;
}

export type StreamChunk =
  | string
  | { type: "token"; content: string }
  | { type: "thinking"; content: string }
  | { type: "tool_start"; name: string; input: any }
  | { type: "tool_end"; name: string; output: string }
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
  ensureSession(options.sessionId);
  const sid = options.sessionId;

  const state: any = { sessionId: sid, personaId: getSessionPersona(sid) || "lucky" };

  if (options.task) {
    state.taskContext = { type: "task" as const, taskId: `task-${Date.now()}`, name: options.task.name, description: options.task.description, createdAt: Date.now() };
    log.info({ task: options.task.name, sessionId: sid }, "Task execution triggered");
  }

  let hasCheckpoint = false;
  try { hasCheckpoint = (await compiled!.getState({ configurable: { thread_id: sid } })) !== undefined; } catch {}

  if (!hasCheckpoint) {
    const systemPrompt = await buildSystemPrompt(sid, state.personaId, message);
    state.messages = systemPrompt ? [new SystemMessage(systemPrompt)] : [];
  }
  state.messages = [...(state.messages ?? []), new HumanMessage(message)];

  if (options.streaming) return runStream(state, sid);
  return runInvoke(state, sid);
}

async function runInvoke(state: any, sessionId: string): Promise<string> {
  try {
    const start = Date.now();
    const result = await compiled!.invoke(state, { recursionLimit: 100, configurable: { thread_id: sessionId } });

    if (isInterrupted(result)) {
      return `[Interrupted: ${(result as any)[INTERRUPT]?.map((i: any) => i.value?.type).join(", ")}]`;
    }

    // Mirror checkpoint state to session file for external consumers
    const lastAi = [...result.messages].reverse().find((m: any) => m._getType?.() === "ai");
    const errors = result.errors?.length ? `\n[Errors: ${result.errors.map((e: any) => `${e.node}: ${e.message}`).join("; ")}]` : "";
    log.debug({ sessionId, elapsed: Date.now() - start }, "Invoke complete");
    return (extractText(lastAi?.content || "") || "No response") + errors;
  } catch (e: any) {
    log.error({ err: e.message, sessionId }, "Invoke failed");
    return `Error: ${e.message}`;
  }
}

async function runStream(state: any, sessionId: string): Promise<AsyncGenerator<StreamChunk>> {
  return (async function* () {
    const stream = await compiledStreaming!.stream(state, {
      recursionLimit: 100, configurable: { thread_id: sessionId }, streamMode: ["messages", "values"] as any,
    } as any);
    yield* processStream(stream, state.messages ?? [], sessionId);
  })();
}

async function runResume(options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  const r = options.resume!;
  const cmd = new Command({ resume: { approved: r.approved, feedback: r.feedback } });
  const cfg: RunnableConfig = { recursionLimit: 100, configurable: { thread_id: options.sessionId } };
  log.info({ sessionId: options.sessionId, approved: r.approved }, "Resuming after interrupt");

  if (options.streaming) {
    return (async function* () {
      const stream = await compiledStreaming!.stream(cmd as any, { ...cfg, streamMode: ["messages", "values"] as any } as any);
      yield* processStream(stream, [], options.sessionId);
    })();
  }

  try {
    const result = await compiled!.invoke(cmd as any, cfg);
    if (isInterrupted(result)) return `[Interrupted]`;
    const lastAi = [...result.messages].reverse().find((m: any) => m._getType?.() === "ai");
    return extractText(lastAi?.content || "") || "Done";
  } catch (e: any) {
    log.error({ err: e.message, sessionId: options.sessionId }, "Resume failed");
    return `Error: ${e.message}`;
  }
}

// ── Stream processor ──
function extractInterrupt(obj: any): StreamChunk | null {
  if (!isInterrupted(obj)) return null;
  for (const i of ((obj as any)[INTERRUPT] as Array<{ value?: any }> || [])) {
    if (i.value?.type === "tool_approval") return { type: "interrupt", approvals: i.value.approvals ?? [] };
  }
  return null;
}

async function* processStream(stream: AsyncIterable<any>, initMessages: BaseMessage[], sessionId: string): AsyncGenerator<StreamChunk> {
  let collected: BaseMessage[] = [...initMessages];
  let errorCount = 0;
  const start = Date.now();

  for await (const chunk of stream) {
    const i = extractInterrupt(chunk) ?? (Array.isArray(chunk) ? extractInterrupt((chunk as any)[1]) : null);
    if (i) { yield i; return; }

    if (!Array.isArray(chunk)) continue;
    const [mode, data] = chunk as [string, any];

    if (mode === "messages" && data?.["0"]?.type === "ai") {
      for (const b of Array.isArray(data["0"].content) ? data["0"].content : []) {
        if (b.thinking) yield { type: "thinking", content: b.thinking };
        if (b.text) yield { type: "token", content: b.text };
        if (b.type === "tool_use" && b.name) yield { type: "tool_start", name: b.name, input: b.input ?? {} };
      }
    }

    if (mode === "values" && data) {
      if (data.phase) yield { type: "phase", phase: data.phase };
      if (data.errors?.length) {
        errorCount += data.errors.length;
        yield { type: "error", errors: data.errors };
      }
      if (data.messages) collected = data.messages;
    }
  }

  log.debug({ sessionId, elapsed: Date.now() - start, errors: errorCount }, "Stream complete");
}

// ── State inspection ──
export async function getAgentState(sessionId: string) {
  if (!compiled) throw new Error("Not initialized");
  return compiled.getState({ configurable: { thread_id: sessionId } });
}

export async function getAgentStateHistory(sessionId: string, limit = 10) {
  if (!compiled) throw new Error("Not initialized");
  const history: any[] = [];
  for await (const s of compiled.getStateHistory({ configurable: { thread_id: sessionId }, limit } as any)) {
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
export function getToolNames(): string[] { return [...toolNames]; }
export { routeMessage, handleChatMode, handleTaskMode, streamModeResponse } from "./router.js";
export type { InteractionMode, RoutingDecision } from "./router.js";

export async function handleMessage(
  message: string, options?: { sessionId?: string; history?: Array<{ role: string; content: string }> },
): Promise<{ mode: "chat" | "task"; response: string }> {
  await initAgent();
  const r = await invoke(message, { sessionId: options?.sessionId || DEFAULT_SESSION, streaming: false }) as string;
  return { mode: "chat", response: r };
}

// ── Session compaction ──
export async function compactSession(sessionId: string): Promise<string> {
  if (!compiled) return "Agent not initialized";

  // Read current state from checkpoint
  const state = await compiled.getState({ configurable: { thread_id: sessionId } });
  const msgs: BaseMessage[] = (state?.values as any)?.messages ?? [];
  if (msgs.length < 4) return "History too short";

  // Compact via graph — result goes to compact.<sid> checkpoint
  const resp = await compiled.invoke({
    messages: [new SystemMessage("Summarize concisely."), ...msgs.slice(0, -2), new HumanMessage("Summarize under 500 words.")],
    sessionId, personaId: "",
  }, { recursionLimit: 50, configurable: { thread_id: `compact.${sessionId}` } });

  const summary = extractText([...resp.messages].reverse().find((m: any) => m._getType?.() === "ai")?.content || "");
  log.info({ sessionId, summaryLen: summary.length }, "Session compacted");
  return `Compacted. Summary: ${summary.slice(0, 200)}...`;
}

async function buildSystemPrompt(sessionId: string, personaId: string, userMessage?: string): Promise<string> {
  const persona = await buildPersonaPrompt(personaId, sessionId);
  let mem = "";
  if (userMessage) mem = await buildMemoryContext(sessionId, userMessage);
  const msg = await SystemMessagePromptTemplate.fromTemplate(
    ["{persona}", knowledgeContext && "{knowledge}", skillsPrompt && "Skills:\n{skills}", mem && "{memory}"].filter(Boolean).join("\n\n"),
  ).format({ persona, knowledge: knowledgeContext, skills: skillsPrompt, memory: mem });
  return msg.content as string;
}
