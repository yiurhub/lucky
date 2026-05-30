import { compileAgentGraph } from "./graph.js";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, trimMessages } from "@langchain/core/messages";
import { RunnableConfig } from "@langchain/core/runnables";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { loadConfig, getProviderConfig, getModelConfig } from "@/config/index.js";
import { toolNames } from "./tools.js";
import { buildPersonaPrompt } from "@/services/persona.js";
import { getSession, createSession, saveMessages, loadMessagesData } from "@/services/session.js";
import { buildMemoryContext } from "@/services/memory.js";
import { routeMessage, handleChatMode, handleTaskMode } from "./router.js";

let compiledGraphs: { nonStreaming: { graph: any; llm: any }; streaming: { graph: any; llm: any } } | null = null;
let skillsPrompt = "";
let initialized = false;

function createLLM(streaming: boolean, sessionId?: string) {
  const config = loadConfig();
  // Session config > global config for model
  let modelId = config.defaults?.model?.primary || "";
  if (sessionId) {
    const s = getSession(sessionId);
    if (s?.config?.model) modelId = s.config.model;
  }
  const modelInfo = getModelConfig(modelId);
  const provider = getProviderConfig(modelInfo!.provider);
  if (provider!.api.startsWith("openai") || provider!.api === "ollama") {
    return new ChatOpenAI({ apiKey: provider!.apiKey || "not-needed", model: modelInfo!.model.id, configuration: { baseURL: provider!.baseUrl }, streaming });
  }
  return new ChatAnthropic({ apiKey: provider!.apiKey, model: modelInfo!.model.id, clientOptions: { baseURL: provider!.baseUrl }, streaming });
}

export async function initAgent(): Promise<void> {
  if (initialized) return;
  const config = loadConfig();
  const modelInfo = getModelConfig(config.defaults?.model?.primary || "");
  if (!modelInfo) { console.log("No model config"); return; }

  compiledGraphs = compileAgentGraph(createLLM(false), createLLM(true));
  initialized = true;

  // Load skills prompt for injection
  try {
    const { getAllSkillsPrompt } = await import("@/services/skill.js");
    skillsPrompt = await getAllSkillsPrompt();
  } catch {}

  console.log(`Agent: ${config.defaults?.model?.primary || ""} | Tools: ${toolNames.join(", ")}`);

  // Load knowledge base context once at init
  try {
    const { loadKnowledgeContext } = await import("@/services/knowledge.js");
    knowledgeContext = loadKnowledgeContext();
  } catch {}
}

let knowledgeContext = "";

const systemPromptTemplate = SystemMessagePromptTemplate.fromTemplate(
  ["{persona}",
   "{knowledge_context}",
   skillsPrompt ? "Available skills:\n{skills}" : "",
   "{memory_context}",
  ].filter(Boolean).join("\n\n")
);

async function buildSystemPrompt(sessionId: string, userMessage?: string, personaId?: string): Promise<string> {
  const persona = personaId
    ? await buildPersonaPrompt(personaId)
    : await buildPersonaPrompt(undefined, sessionId);

  // Auto-retrieve relevant memories for the current message and session+persona context
  let memoryContext = "";
  if (userMessage) {
    memoryContext = await buildMemoryContext(sessionId, userMessage);
  }

  const msg = await systemPromptTemplate.format({
    persona,
    knowledge_context: knowledgeContext,
    skills: skillsPrompt,
    memory_context: memoryContext,
  });
  return msg.content as string;
}

function ensureSession(sid: string) {
  if (!getSession(sid)) createSession(sid);
}

function deserializeMessage(raw: any): any {
  if (!raw?.id || !raw?.kwargs) return null;
  const [mod, , type] = raw.id;
  const content = raw.kwargs.content;
  const toolCalls = raw.kwargs.tool_calls;
  const toolCallId = raw.kwargs.tool_call_id;

  if (type === "HumanMessage") return new HumanMessage(content);
  if (type === "AIMessage") {
    const ai = new AIMessage(content || "");
    if (toolCalls?.length) ai.tool_calls = toolCalls;
    return ai;
  }
  if (type === "SystemMessage") return new SystemMessage(content);
  if (type === "ToolMessage") return new ToolMessage({ content, tool_call_id: toolCallId || "" });
  return null;
}

/** Get the model's context window for a session (fallback 64000). */
function getContextWindow(sessionId?: string): number {
  const config = loadConfig();
  let modelId = config.defaults?.model?.primary || "";
  if (sessionId) {
    const s = getSession(sessionId);
    if (s?.config?.model) modelId = s.config.model;
  }
  const info = getModelConfig(modelId);
  return info?.model?.contextWindow || 64000;
}

/** Load and auto-trim messages when approaching 80% of context window. */
async function loadMessages(sessionId: string): Promise<any[]> {
  const rawMsgs = loadMessagesData(sessionId);
  const msgs = rawMsgs.map(deserializeMessage).filter(Boolean);
  if (!msgs.length) return [];
  const contextWindow = getContextWindow(sessionId);
  const maxTokens = Math.floor(contextWindow * 0.8); // 80% auto-trim threshold
  return await trimMessages(msgs, {
    maxTokens,
    strategy: "last",
    tokenCounter: (ms) => ms.reduce((n, m) => n + String(m.content || "").length / 4, 0),
    startOn: "human",
  });
}

/** Manually compact a session: summarize history, keep only summary + last N messages. */
export async function compactSession(sessionId: string, personaId?: string): Promise<string> {
  if (!compiledGraphs) return "Agent not initialized";
  const rawMsgs = loadMessagesData(sessionId);
  const msgs = rawMsgs.map(deserializeMessage).filter(Boolean);
  if (msgs.length < 4) return "History too short to compact";

  // Build compression prompt
  const summaryPrompt = [
    "Summarize the conversation above into a concise running summary. Include:",
    "- Key decisions made",
    "- Important facts and context",
    "- Pending tasks or open questions",
    "Keep it under 500 words.",
  ].join("\n");

  // Invoke LLM with conversation + summarization prompt
  const msgList = [
    new SystemMessage("You are a conversation summarizer. Output only the summary, no preamble."),
    ...msgs.slice(0, -2), // exclude last exchange
    new HumanMessage(summaryPrompt),
  ];
  try {
    const result = await compiledGraphs.nonStreaming.graph.invoke(
      { messages: msgList },
      { recursionLimit: 50, configurable: { sessionId } },
    );
    const respMsgs = result.messages.slice(msgList.length);
    const summary = extractText(respMsgs.find((m: any) => m._getType?.() === "ai")?.content || "");

    // Keep: summary + last 2 exchanges
    const lastMsgs = msgs.slice(-4); // last 2 human+ai pairs
    const compressed = [
      new HumanMessage(`[Conversation summary: ${summary.slice(0, 1000)}]`),
      new AIMessage("Understood. I'll proceed with this context."),
      ...lastMsgs,
    ];
    saveMessages(sessionId, compressed);
    return `Compacted. Kept ${lastMsgs.length} messages + summary (${summary.length} chars).`;
  } catch (e: any) { return `Compact failed: ${e.message}`; }
}

function extractText(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return String(content || "");
}

function extractThinking(content: any): string {
  if (typeof content === "string") return "";
  if (Array.isArray(content)) return content.filter((b: any) => b.type === "thinking").map((b: any) => b.thinking).join("");
  return "";
}

interface InvokeOptions {
  sessionId: string;
  personaId?: string;
  attachments?: Array<{ mimeType: string; data: string }>;
  streaming?: boolean;
}

type StreamChunk = string | { type: string; name?: string; input?: any; output?: string; content?: string };

export async function invoke(message: string, options: InvokeOptions & { streaming: true }): Promise<AsyncGenerator<StreamChunk>>;
export async function invoke(message: string, options: InvokeOptions & { streaming?: false }): Promise<string>;
export async function invoke(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>>;
export async function invoke(message: string, options: InvokeOptions): Promise<string | AsyncGenerator<StreamChunk>> {
  if (!compiledGraphs) throw new Error("Not initialized");

  if (options.streaming) {
    return (async function*() {
      ensureSession(options.sessionId);

      const personaPrompt = options.personaId
        ? await buildSystemPrompt(options.sessionId, message, options.personaId)
        : await buildSystemPrompt(options.sessionId, message);

      const prevMsgs = await loadMessages(options.sessionId);
      const msgList: any[] = [];
      if (personaPrompt) msgList.push(new SystemMessage(personaPrompt));
      msgList.push(...prevMsgs);
      msgList.push(new HumanMessage(message));

      const allMsgs = [...prevMsgs, new HumanMessage(message)];
      let fullText = "";
      const config: RunnableConfig = { recursionLimit: 100, configurable: { sessionId: options.sessionId } };
      const stream = compiledGraphs.streaming.graph.streamEvents({ messages: msgList }, { ...config, version: "v2" });

      let pendingToolCall: { id: string; name: string; args: any } | null = null;
      let fullThinking = "";

      for await (const event of stream) {
        if (event.event === "on_chat_model_stream") {
          const chunk = event.data?.chunk;
          if (chunk?.content) {
            const thinking = extractThinking(chunk.content);
            if (thinking) { fullThinking += thinking; yield { type: "thinking", content: thinking }; }
            const text = extractText(chunk.content);
            if (text) { fullText += text; yield text; }
          }
        } else if (event.event === "on_tool_start") {
          pendingToolCall = { id: event.run_id || crypto.randomUUID(), name: event.name, args: event.data?.input || {} };
          yield { type: "tool_start", name: event.name, input: event.data?.input };
        } else if (event.event === "on_tool_end") {
          const out = event.data?.output;
          const output = typeof out === "string" ? out : out?.content || out?.text || "";
          if (output) yield { type: "tool_end", name: event.name, output: String(output) };
          if (pendingToolCall) {
            const ai = new AIMessage({ content: "", tool_calls: [{ id: pendingToolCall.id, name: pendingToolCall.name, args: pendingToolCall.args, type: "tool_call" }] });
            allMsgs.push(ai);
            allMsgs.push(new ToolMessage({ content: String(output), tool_call_id: pendingToolCall.id }));
            pendingToolCall = null;
          }
        }
      }

      if (fullText || fullThinking) {
        const content = fullThinking
          ? [{ type: "thinking", thinking: fullThinking }, { type: "text", text: fullText }]
          : fullText;
        allMsgs.push(new AIMessage(content));
      }
      saveMessages(options.sessionId, allMsgs);
    })();
  }

  // Non-streaming
  ensureSession(options.sessionId);

  const personaPrompt = options.personaId
    ? await buildSystemPrompt(options.sessionId, message, options.personaId)
    : await buildSystemPrompt(options.sessionId, message);

  const prevMsgs = await loadMessages(options.sessionId);
  const msgList: any[] = [];
  if (personaPrompt) msgList.push(new SystemMessage(personaPrompt));
  msgList.push(...prevMsgs);
  msgList.push(new HumanMessage(message));

  // Save user message
  const allMsgs = [...prevMsgs, new HumanMessage(message)];

  try {
    const config: RunnableConfig = { recursionLimit: 100, configurable: { sessionId: options.sessionId } };
    const finalState = await compiledGraphs.nonStreaming.graph.invoke({ messages: msgList }, config);
    const respMsgs: any[] = finalState.messages.slice(msgList.length);

    // Store full chain: u/a/t/o (skip human & system already in allMsgs)
    saveMessages(options.sessionId, [...allMsgs, ...respMsgs.filter((m: any) => {
      const t = m._getType?.();
      return t !== "human" && t !== "system";
    })]);

    const lastAi = [...respMsgs].reverse().find((m: any) => m._getType?.() === "ai");
    return extractText(lastAi?.content || "") || "No response";
  } catch (e: any) { return `Error: ${e.message}`; }
}

/**
 * Cron invoke — runs agent without persisting to session message history.
 * The result is stored in NeoMemory, not in the session conversation.
 */
export async function cronInvoke(task: string, sessionId: string, personaId?: string): Promise<string> {
  if (!compiledGraphs) throw new Error("Not initialized");
  const personaPrompt = personaId
    ? await buildSystemPrompt(sessionId, task, personaId)
    : await buildSystemPrompt(sessionId, task);
  const msgList: any[] = [];
  if (personaPrompt) msgList.push(new SystemMessage(personaPrompt));
  msgList.push(new HumanMessage(task));
  try {
    const result = await compiledGraphs.nonStreaming.graph.invoke(
      { messages: msgList },
      { recursionLimit: 50, configurable: { sessionId } },
    );
    const respMsgs = result.messages.slice(msgList.length);
    const lastAi = [...respMsgs].reverse().find((m: any) => m._getType?.() === "ai");
    return extractText(lastAi?.content || "") || "No response";
  } catch (e: any) { return `Error: ${e.message}`; }
}

export function isAgentInitialized(): boolean { return initialized; }
export function getChatAgent(): any { return compiledGraphs?.nonStreaming.graph || null; }
export function getToolNames(): string[] { return [...toolNames]; }
export { routeMessage, handleChatMode, handleTaskMode, streamModeResponse, type InteractionMode, type RoutingDecision } from "./router.js";

export async function handleMessage(
  message: string, options?: { sessionId?: string; history?: Array<{ role: string; content: string }> },
): Promise<{ mode: "chat" | "task"; response: string }> {
  await initAgent();
  const r = await invoke(message, { sessionId: options?.sessionId || "main", streaming: false }) as string;
  return { mode: "chat", response: r };
}
