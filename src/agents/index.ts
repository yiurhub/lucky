import { igniteEngine, Message } from "multi-llm-ts";
import { loadConfig, getProviderConfig, getModelConfig, getEngineType } from "../config/index.js";
import { allPlugins, toolNames } from "./tools.js";
import { routeMessage, handleChatMode, handleTaskMode, type InteractionMode, type RoutingDecision } from "./router.js";
import { buildPersonaPrompt } from "../services/persona.js";
import { setCurrentSession } from "../services/filesystem.js";

let chatAgentInstance: any = null;
let initialized = false;

// Build tool prompt for injection into messages
function buildToolPrompt(): string {
  if (allPlugins.length === 0) return "";
  const lines = allPlugins.map(p => {
    const params = p.getParameters().map((a: any) => `${a.name}:${a.type}${a.required ? "(required)" : ""}`).join(", ");
    return `- ${p.getName()}(${params}): ${p.getDescription()}`;
  });
  return `\n\nYou have access to these tools. To use a tool, output a tool call in ONE of these formats:\n1. JSON: {"tool": "<name>", "args": {"param": "value"}}\n2. XML: <minimax:tool_call><invoke name="<name>"><args: {"param": "value"}/></invoke>\n\nAvailable tools:\n${lines.join("\n")}\n`;
}

export async function initAgent(): Promise<void> {
  if (initialized) return;
  const config = loadConfig();
  const modelInfo = getModelConfig(config.models.default);
  if (!modelInfo) { console.log("No valid model config"); return; }
  const provider = getProviderConfig(modelInfo.provider);
  if (!provider) { console.log("Provider not found"); return; }

  const engine = igniteEngine(getEngineType(modelInfo.provider), {
    apiKey: provider.apiKey, baseURL: provider.baseUrl, model: { chat: modelInfo.model.id },
  });
  if ((engine as any).client && provider.baseUrl) (engine as any).client.baseURL = provider.baseUrl;

  // Register plugins for multi-llm-ts native tool calling (if supported by model)
  for (const p of allPlugins) engine.addPlugin(p);

  chatAgentInstance = { engine, modelName: modelInfo.model.id };
  initialized = true;
  console.log(`Agent: ${config.models.default} | Tools(${toolNames.length}): ${toolNames.join(", ")}`);
}

export function getChatAgent(): any {
  if (!chatAgentInstance) throw new Error("Not initialized");
  return chatAgentInstance;
}

function getPlugin(name: string) {
  return allPlugins.find(p => p.getName() === name);
}

/** Execute a tool from JSON call and return result */
async function executeToolCall(toolName: string, args: any): Promise<string> {
  const plugin = getPlugin(toolName);
  if (!plugin) return `Error: Unknown tool "${toolName}"`;
  try {
    const result = await plugin.execute(args);
    return JSON.stringify(result);
  } catch (e: any) {
    return `Error: ${e.message}`;
  }
}

export async function sendMessage(
  message: string,
  options?: { sessionId?: string; personaId?: string; history?: Array<{ role: string; content: string }> }
): Promise<string> {
  const llm = getChatAgent();
  if (options?.sessionId) setCurrentSession(options.sessionId);

  const personaPrompt = options?.personaId
    ? buildPersonaPrompt(options.personaId)
    : options?.sessionId ? buildPersonaPrompt(undefined, options.sessionId) : buildPersonaPrompt();

  // Build thread as plain objects (complete() takes plain objects too)
  const thread: Array<{ role: string; content: string }> = [];
  if (personaPrompt) thread.push({ role: "system", content: personaPrompt });
  if (options?.history) {
    for (const h of options.history) thread.push({ role: h.role === "assistant" ? "assistant" : "user", content: h.content });
  }
  thread.push({ role: "user", content: message + buildToolPrompt() });

  try {
    // Multi-turn tool calling loop
    let response = "";
    const maxTurns = 5;

    for (let turn = 0; turn < maxTurns; turn++) {
      let text = "";
      // Use underlying client directly (bypasses multi-llm-ts thinking bug)
      const client = (llm.engine as any).client;
      if (client) {
        const s = thread.find((m: any) => m.role === "system");
        const c = thread.filter((m: any) => m.role !== "system");
        const raw = await client.messages.create({
          model: llm.modelName, max_tokens: 8192,
          system: s?.content,
          messages: c.map((m: any) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content })),
        });
        text = raw.content?.filter((b: any) => b.type === "text").map((b: any) => b.text).join("") || "";
      } else {
        const result = await llm.engine.complete(thread.map(m => new Message(m.role as any, m.content))) as any;
        text = result?.content || "";
      }
      if (!text) break;

      // Parse tool call from model response
      let toolName = "";
      let args: any = {};

      // Format 1: JSON
      const jsonMatch = text.match(/\{"tool"\s*:\s*"([^"]+)"\s*,\s*"args"\s*:\s*(\{[^}]+\})\s*\}/);
      if (jsonMatch) {
        toolName = jsonMatch[1];
        try { args = JSON.parse(jsonMatch[2]); } catch {}
      }
      // Format 2: XML <invoke name="x"> or <minimax:tool_call>
      if (!toolName) {
        const invMatch = text.match(/<invoke\s+name\s*=\s*"([^"]+)"[^>]*>/i);
        if (invMatch) {
          toolName = invMatch[1];
          const argsBlock = text.match(/<args[^>]*>(.*?)<\/args>/s) || text.match(/"args"\s*:\s*(\{[^}]+\})/);
          if (argsBlock) { try { args = JSON.parse(argsBlock[1]); } catch {} }
        }
      }

      if (toolName) {
        const toolResult = await executeToolCall(toolName, args);
        thread.push({ role: "assistant", content: text });
        thread.push({ role: "user", content: `Tool result: ${toolResult}\n\nContinue.` });
        response = text;
      } else {
        response = text;
        break;
      }
    }

    return response || "No response";
  } catch (e: any) {
    console.error("sendMessage error:", e.message);
    return `Error: ${e.message}`;
  }
}

export async function *streamMessage(
  message: string,
  options?: { sessionId?: string; personaId?: string; history?: Array<{ role: string; content: string }> }
): AsyncGenerator<string, void, unknown> {
  const response = await sendMessage(message, options);
  for (let i = 0; i < response.length; i += 2) {
    yield response.slice(i, i + 2);
    await new Promise(r => setTimeout(r, 8));
  }
}

export function isAgentInitialized(): boolean { return initialized; }
export function getToolNames(): string[] { return [...toolNames]; }
export { type InteractionMode, type RoutingDecision, routeMessage, handleChatMode, handleTaskMode } from "./router.js";

export async function handleMessage(
  message: string,
  options?: { sessionId?: string; history?: Array<{ role: string; content: string }> }
): Promise<{ mode: InteractionMode; response: string }> {
  const routing = await routeMessage(message, options?.history);
  if (routing.mode === "task") return { mode: "task", response: await handleTaskMode(message, options?.history) };
  return { mode: "chat", response: await handleChatMode(message, options?.history) };
}
