import { createAgent } from "langchain";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, trimMessages } from "@langchain/core/messages";
import { RunnableConfig } from "@langchain/core/runnables";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { loadConfig, getProviderConfig, getModelConfig } from "../config/index.js";
import { tools, toolNames } from "./tools.js";
import { buildPersonaPrompt } from "../services/persona.js";
import { setCurrentSession } from "../services/filesystem.js";
import { getSession, addMessage, createSession } from "../services/session.js";
import { routeMessage, handleChatMode, handleTaskMode, type InteractionMode } from "./router.js";

let agent: any = null;
let agentStreaming: any = null;
let skillsPrompt = "";
let initialized = false;

function createLLM(streaming: boolean) {
  const config = loadConfig();
  const modelInfo = getModelConfig(config.models.default);
  const provider = getProviderConfig(modelInfo!.provider);
  if (provider!.api.startsWith("openai") || provider!.api === "ollama") {
    return new ChatOpenAI({ apiKey: provider!.apiKey || "not-needed", model: modelInfo!.model.id, configuration: { baseURL: provider!.baseUrl }, streaming });
  }
  return new ChatAnthropic({ apiKey: provider!.apiKey, model: modelInfo!.model.id, clientOptions: { baseURL: provider!.baseUrl }, streaming });
}

export async function initAgent(): Promise<void> {
  if (initialized) return;
  const config = loadConfig();
  const modelInfo = getModelConfig(config.models.default);
  if (!modelInfo) { console.log("No model config"); return; }

  agent = createAgent({ model: createLLM(false) as any, tools });
  agentStreaming = createAgent({ model: createLLM(true) as any, tools });
  initialized = true;

  // Load skills prompt for injection
  try {
    const { getAllSkillsPrompt } = await import("../services/skill.js");
    skillsPrompt = await getAllSkillsPrompt();
  } catch {}

  console.log(`Agent: ${config.models.default} | Tools: ${toolNames.join(", ")}`);
}

function getCliCommands(): string {
  try {
    // Dynamic extract from Commander program
    const program = require("../../cli/index.js").default;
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

async function loadMessages(sessionId: string, maxTokens = 64000): Promise<any[]> {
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
          const ai = new AIMessage("");
          ai.tool_calls = [{ id: m.toolCall.id, name: m.toolCall.name, args: m.toolCall.input, type: "tool_call" }];
          msgs.push(ai);
        }
        break;
      }
      case "observation": {
        if (m.toolResult) {
          const name = m.toolResult.tool_call_id || "";
          msgs.push(new ToolMessage({ content: m.toolResult.content, tool_call_id: name }));
        }
        break;
      }
    }
  }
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

      const msgList: any[] = [];
      if (personaPrompt) msgList.push(new SystemMessage(personaPrompt));
      msgList.push(...await loadMessages(options.sessionId));
      msgList.push(new HumanMessage(message));
      addMessage(options.sessionId, { role: "user", content: message });

      let fullText = "";
      const config: RunnableConfig = { configurable: { sessionId: options.sessionId } };
      const stream = await agentStreaming.streamEvents({ messages: msgList }, { ...config, version: "v2" });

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
          if (output) {
            yield { type: "tool_end", name: event.name, output: String(output) };
            addMessage(options.sessionId, { role: "observation", content: String(output) });
          }
        }
      }

      if (fullText) addMessage(options.sessionId, { role: "assistant", content: fullText });
    })();
  }

  // Non-streaming
  setCurrentSession(options.sessionId);
  ensureSession(options.sessionId);

  const personaPrompt = options.personaId
    ? await buildSystemPrompt(options.sessionId, options.personaId)
    : await buildSystemPrompt(options.sessionId);

  const msgList: any[] = [];
  if (personaPrompt) msgList.push(new SystemMessage(personaPrompt));
  msgList.push(...await loadMessages(options.sessionId));
  msgList.push(new HumanMessage(message));
  addMessage(options.sessionId, { role: "user", content: message });

  try {
    const config: RunnableConfig = { configurable: { sessionId: options.sessionId } };
    const resp = await agent.invoke({ messages: msgList }, config);
    const msgs: any[] = resp.messages || [];
    let text = "";

    // Save all messages from agent response (u/a/t/o chain)
    for (const m of msgs) {
      const type = m._getType?.() || m.constructor?.name || "";
      const content = extractText(m.content || "");

      if (type === "human" || m.role === "user") continue; // already saved

      if (m.tool_calls?.length) {
        // Model requested tool calls → store as "tool"
        for (const tc of m.tool_calls) {
          addMessage(options.sessionId, { role: "tool", content: `${tc.name}: ${JSON.stringify(tc.args)}`, toolCall: { id: tc.id || tc.name, name: tc.name, input: tc.args } });
        }
      }

      if (type === "tool" || m.tool_call_id) {
        // Tool result → store as "observation"
        addMessage(options.sessionId, { role: "observation", content: content || String(m.content || ""), toolResult: { tool_call_id: m.tool_call_id || "", content: content || String(m.content || "") } });
      } else if (content) {
        // AI text response
        text = content;
        addMessage(options.sessionId, { role: "assistant", content: text });
      }
    }

    return text || "No response";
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
