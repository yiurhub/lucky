import { createAgent } from "langchain";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, trimMessages } from "@langchain/core/messages";
import { RunnableConfig } from "@langchain/core/runnables";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { loadConfig, getProviderConfig, getModelConfig } from "@/config/index.js";
import { tools, toolNames } from "./tools.js";
import { buildPersonaPrompt } from "@/services/persona.js";
import { setCurrentSession } from "@/services/filesystem.js";
import { getSession, createSession, saveMessages, loadMessagesData } from "@/services/session.js";
import { routeMessage, handleChatMode, handleTaskMode, type InteractionMode } from "./router.js";
import { program } from "commander";

let agent: any = null;
let agentStreaming: any = null;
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

  agent = createAgent({ model: createLLM(false) as any, tools });
  agentStreaming = createAgent({ model: createLLM(true) as any, tools });
  initialized = true;

  // Load skills prompt for injection
  try {
    const { getAllSkillsPrompt } = await import("@/services/skill.js");
    skillsPrompt = await getAllSkillsPrompt();
  } catch {}

  console.log(`Agent: ${config.defaults?.model?.primary || ""} | Tools: ${toolNames.join(", ")}`);
}

function getCliCommands(): string {
  try {
    // Dynamic extract from Commander program
    const cmds: string[] = program.commands.map((c: any) => {
      const name = c.name();
      const desc = c.description();
      return `/${name} — ${desc}`;
    });
    return cmds.join(" | ") || "/help — show commands";
  } catch { return "/help — show commands"; }
}

const systemPromptTemplate = SystemMessagePromptTemplate.fromTemplate(
  ["{persona}",
   skillsPrompt ? "Available skills:\n{skills}" : "",
   "CLI commands: {commands}",
  ].filter(Boolean).join("\n\n")
);

async function buildSystemPrompt(sessionId: string, personaId?: string): Promise<string> {
  const persona = personaId
    ? await buildPersonaPrompt(personaId)
    : await buildPersonaPrompt(undefined, sessionId);
  const msg = await systemPromptTemplate.format({
    persona, skills: skillsPrompt, commands: getCliCommands(),
  });
  return msg.content as string;
}

function ensureSession(sid: string) {
  if (!getSession(sid)) createSession(sid, undefined, sid);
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

async function loadMessages(sessionId: string, maxTokens = 64000): Promise<any[]> {
  const rawMsgs = loadMessagesData(sessionId);
  const msgs = rawMsgs.map(deserializeMessage).filter(Boolean);
  if (!msgs.length) return [];
  return await trimMessages(msgs, {
    maxTokens,
    strategy: "last",
    tokenCounter: (ms) => ms.reduce((n, m) => n + String(m.content || "").length / 4, 0),
    startOn: "human",
  });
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
  if (!agent) throw new Error("Not initialized");

  if (options.streaming) {
    return (async function*() {
      setCurrentSession(options.sessionId);
      ensureSession(options.sessionId);

      const personaPrompt = options.personaId
        ? await buildSystemPrompt(options.sessionId, options.personaId)
        : await buildSystemPrompt(options.sessionId);

      const prevMsgs = await loadMessages(options.sessionId);
      const msgList: any[] = [];
      if (personaPrompt) msgList.push(new SystemMessage(personaPrompt));
      msgList.push(...prevMsgs);
      msgList.push(new HumanMessage(message));

      const allMsgs = [...prevMsgs, new HumanMessage(message)];
      let fullText = "";
      const config: RunnableConfig = { recursionLimit: 100, configurable: { sessionId: options.sessionId } };
      const stream = await agentStreaming.streamEvents({ messages: msgList }, { ...config, version: "v2" });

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
  setCurrentSession(options.sessionId);
  ensureSession(options.sessionId);

  const personaPrompt = options.personaId
    ? await buildSystemPrompt(options.sessionId, options.personaId)
    : await buildSystemPrompt(options.sessionId);

  const prevMsgs = await loadMessages(options.sessionId);
  const msgList: any[] = [];
  if (personaPrompt) msgList.push(new SystemMessage(personaPrompt));
  msgList.push(...prevMsgs);
  msgList.push(new HumanMessage(message));

  // Save user message
  const allMsgs = [...prevMsgs, new HumanMessage(message)];

  try {
    const config: RunnableConfig = { recursionLimit: 100, configurable: { sessionId: options.sessionId } };
    const resp = await agent.invoke({ messages: msgList }, config);
    const respMsgs: any[] = resp.messages || [];

    // Store full chain: u/a/t/o (skip human & system already in allMsgs)
    saveMessages(options.sessionId, [...allMsgs, ...respMsgs.filter((m: any) => {
      const t = m._getType?.();
      return t !== "human" && t !== "system";
    })]);

    const lastAi = [...respMsgs].reverse().find((m: any) => m._getType?.() === "ai");
    return extractText(lastAi?.content || "") || "No response";
  } catch (e: any) { return `Error: ${e.message}`; }
}

export function isAgentInitialized(): boolean { return initialized; }
export function getChatAgent(): any { return agent; }
export function getToolNames(): string[] { return [...toolNames]; }
export { type InteractionMode, type RoutingDecision, routeMessage, handleChatMode, handleTaskMode } from "./router.js";

export async function handleMessage(
  message: string, options?: { sessionId?: string; history?: Array<{ role: string; content: string }> },
): Promise<{ mode: InteractionMode; response: string }> {
  const routing = await routeMessage(message, options?.history);
  const handler = routing.mode === "task" ? handleTaskMode : handleChatMode;
  return { mode: routing.mode, response: await handler(message, options?.history) };
}
