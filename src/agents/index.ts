import { createAgent } from "langchain";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { RunnableConfig } from "@langchain/core/runnables";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { loadConfig, getProviderConfig, getModelConfig } from "../config/index.js";
import { tools, toolNames } from "./tools.js";
import { buildPersonaPrompt } from "../services/persona.js";
import { setCurrentSession } from "../services/filesystem.js";
import { getSession, addMessage, createSession } from "../services/session.js";
import { addMemory } from "../services/memory.js";
import { routeMessage, handleChatMode, handleTaskMode, type InteractionMode } from "./router.js";

let agent: any = null;
let initialized = false;

export async function initAgent(): Promise<void> {
  if (initialized) return;
  const config = loadConfig();
  const modelInfo = getModelConfig(config.models.default);
  if (!modelInfo) { console.log("No model config"); return; }
  const provider = getProviderConfig(modelInfo.provider);
  if (!provider) { console.log("No provider"); return; }

  const llm = (provider.api.startsWith("openai") || provider.api === "ollama")
    ? new ChatOpenAI({ apiKey: provider.apiKey || "not-needed", model: modelInfo.model.id, configuration: { baseURL: provider.baseUrl }, streaming: true })
    : new ChatAnthropic({ apiKey: provider.apiKey, model: modelInfo.model.id, clientOptions: { baseURL: provider.baseUrl }, streaming: true });

  agent = createAgent({ model: llm as any, tools });

  // Load installed skills into agent context
  try {
    const { getAllSkillsPrompt } = await import("../services/skill.js");
    const skillsPrompt = await getAllSkillsPrompt();
    if (skillsPrompt) console.log("Skills loaded into agent context");
  } catch {}

  initialized = true;
  console.log(`Agent: ${config.models.default} | Tools: ${toolNames.join(", ")}`);
}

function ensureSession(sid: string) {
  if (!getSession(sid)) createSession(sid, undefined, sid);
}

function loadMessages(sessionId: string): any[] {
  const s = getSession(sessionId);
  if (!s?.messages?.length) return [];

  const msgs: any[] = [];
  for (const m of s.messages) {
    switch (m.role) {
      case "user":
        msgs.push(new HumanMessage(m.content));
        break;
      case "assistant": {
        const ai = new AIMessage(m.content);
        if (m.toolCall) ai.tool_calls = [{ id: m.toolCall.id, name: m.toolCall.name, args: m.toolCall.input, type: "tool_call" }];
        msgs.push(ai);
        break;
      }
      case "tool": {
        if (m.toolCall) {
          // Tool call request
          const ai = new AIMessage("");
          ai.tool_calls = [{ id: m.toolCall.id, name: m.toolCall.name, args: m.toolCall.input, type: "tool_call" }];
          msgs.push(ai);
        }
        if (m.toolResult) {
          // Tool result (observation)
          msgs.push(new ToolMessage({ content: m.toolResult.content, tool_call_id: m.toolResult.tool_call_id }));
        }
        break;
      }
    }
  }
  return msgs;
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

interface MessageOptions {
  sessionId: string;
  personaId?: string;
  attachments?: Array<{ mimeType: string; data: string }>;
}

export async function sendMessage(message: string, options: MessageOptions): Promise<string> {
  if (!agent) throw new Error("Not initialized");
  setCurrentSession(options.sessionId);
  ensureSession(options.sessionId);

  const personaPrompt = options.personaId
    ? buildPersonaPrompt(options.personaId)
    : buildPersonaPrompt(undefined, options.sessionId);

  const msgList: any[] = [];
  if (personaPrompt) msgList.push(new SystemMessage(personaPrompt));
  msgList.push(...loadMessages(options.sessionId));
  msgList.push(new HumanMessage(message));

  addMessage(options.sessionId, { role: "user", content: message });

  try {
    const config: RunnableConfig = { configurable: { sessionId: options.sessionId } };
    const resp = await agent.invoke({ messages: msgList }, config);
    // Save full u/a/t/o chain to session
    const messages: any[] = resp.messages || [];
    let text = "";
    for (const m of messages) {
      const type = m._getType?.();
      if (type === "human") {
        // already saved before invoke
      } else if (type === "ai") {
        if (m.tool_calls?.length) {
          for (const tc of m.tool_calls) {
            addMessage(options.sessionId, { role: "tool", content: `${tc.name}: ${JSON.stringify(tc.args)}`, toolCall: { id: tc.id, name: tc.name, input: tc.args } });
          }
        }
        if (m.content) {
          text = extractText(m.content);
          if (text) addMessage(options.sessionId, { role: "assistant", content: text });
        }
      } else if (type === "tool") {
        addMessage(options.sessionId, { role: "tool", content: String(m.content || ""), toolResult: { tool_call_id: m.tool_call_id, content: String(m.content || "") } });
      }
    }

    // Auto-save to memory
    if (text) await addMemory(`Q: ${message.slice(0, 100)}\nA: ${text.slice(0, 200)}`, options.sessionId);

    return text || "No response";
  } catch (e: any) { return `Error: ${e.message}`; }
}

type StreamChunk = string | { type: string; name?: string; input?: any; output?: string; content?: string };
export async function* streamMessage(message: string, options: MessageOptions): AsyncGenerator<StreamChunk, void, unknown> {
  if (!agent) throw new Error("Not initialized");
  setCurrentSession(options.sessionId);
  ensureSession(options.sessionId);

  const personaPrompt = options.personaId
    ? buildPersonaPrompt(options.personaId)
    : buildPersonaPrompt(undefined, options.sessionId);

  const msgList: any[] = [];
  if (personaPrompt) msgList.push(new SystemMessage(personaPrompt));
  msgList.push(...loadMessages(options.sessionId));
  msgList.push(new HumanMessage(message));

  addMessage(options.sessionId, { role: "user", content: message });

  let fullText = "";
  const config: RunnableConfig = { configurable: { sessionId: options.sessionId } };
  const stream = await agent.streamEvents({ messages: msgList }, { ...config, version: "v2" });

  for await (const event of stream) {
    if (event.event === "on_chat_model_stream") {
      const chunk = event.data?.chunk;
      if (chunk?.content) {
        const thinking = extractThinking(chunk.content);
        if (thinking) yield { type: "thinking", content: thinking };
        const text = extractText(chunk.content);
        if (text) { fullText += text; yield text; }
      }
    } else if (event.event === "on_tool_start") {
      yield { type: "tool_start", name: event.name, input: event.data?.input };
    } else if (event.event === "on_tool_end") {
      const out = event.data?.output;
      const output = typeof out === "string" ? out : out?.content || out?.text || "";
      if (output) yield { type: "tool_end", name: event.name, output: String(output) };
    }
  }

  if (fullText) addMessage(options.sessionId, { role: "assistant", content: fullText });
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
