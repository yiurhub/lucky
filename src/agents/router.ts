import { igniteEngine, Message } from "multi-llm-ts";
import {
  loadConfig,
  getProviderConfig,
  getModelConfig,
  getEngineType,
} from "../config/index.js";

/**
 * Mode type for routing decisions
 */
export type InteractionMode = "chat" | "task";

/**
 * Routing decision result
 */
export interface RoutingDecision {
  mode: InteractionMode;
  confidence: number;
  reasoning: string;
}

/**
 * Get multi-llm-ts engine for routing/chat/task modes
 */
function getEngine() {
  const config = loadConfig();
  const modelInfo = getModelConfig(config.models.default);
  if (!modelInfo) return null;

  const provider = getProviderConfig(modelInfo.provider);
  if (!provider) return null;

  const engine = igniteEngine(getEngineType(modelInfo.provider), {
    apiKey: provider.apiKey,
    baseURL: provider.baseUrl,
    model: { chat: modelInfo.model.id },
  });
  // Fix multi-llm-ts bug: Anthropic engine doesn't pass baseURL to SDK client
  if ((engine as any).client && provider.baseUrl) {
    (engine as any).client.baseURL = provider.baseUrl;
  }

  return { engine, model: modelInfo.model.id };
}

/**
 * Use LLM to decide if a message should be routed to chat or task mode
 */
export async function routeMessage(
  message: string,
  history?: Array<{ role: string; content: string }>
): Promise<RoutingDecision> {
  const eng = getEngine();

  if (!eng) {
    return { mode: "chat", confidence: 0.5, reasoning: "No model configured" };
  }

  try {
    const routingPrompt = `You are a router. Decide "chat" or "task" mode.

chat: conversational, general questions, no tools needed
task: tool-calling, code execution, file operations, structured tasks

Message: ${message}
${history ? `History: ${history.map(m => `${m.role}: ${m.content}`).join(", ")}` : ""}

Respond ONLY with JSON: {"mode":"chat"|"task","confidence":0.0-1.0,"reasoning":"..."}`;

    const response = await eng.engine.complete(
      [new Message("user", routingPrompt)] as any,
      { model: eng.model, max_tokens: 100 } as any
    );

    const content = typeof response === "string" ? response : (response as any)?.content || "";

    const jsonMatch = content.match(/\{[^}]+\}/s);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          mode: parsed.mode === "task" ? "task" : "chat",
          confidence: Math.max(0, Math.min(1, parsed.confidence || 0.5)),
          reasoning: parsed.reasoning || "Routing decision made",
        };
      } catch { /* fall through */ }
    }

    return heuristicRoute(message);
  } catch (error) {
    console.error("Routing error, using heuristic:", error);
    return heuristicRoute(message);
  }
}

/**
 * Heuristic routing based on keywords
 */
function heuristicRoute(message: string): RoutingDecision {
  const taskKeywords = [
    "write", "read", "file", "code", "execute", "run", "search",
    "find", "create", "delete", "edit", "modify", "analyze",
    "build", "compile", "git", "commit", "import", "export"
  ];

  const messageLower = message.toLowerCase();
  const taskScore = taskKeywords.filter(k => messageLower.includes(k)).length;

  if (taskScore >= 2) {
    return {
      mode: "task",
      confidence: 0.7,
      reasoning: `Task keywords detected (${taskScore} matches)`,
    };
  }

  return {
    mode: "chat",
    confidence: 0.5,
    reasoning: "No task keywords detected, defaulting to chat mode",
  };
}

/**
 * Get LLM client for chat/task modes
 */
/**
 * Handle chat mode via multi-llm-ts engine
 */
export async function handleChatMode(
  message: string,
  history?: Array<{ role: string; content: string }>
): Promise<string> {
  const eng = getEngine();
  if (!eng) return "No model configured";

  const msgs: Message[] = history
    ? [...history.map((m: any) => new Message(m.role, m.content)), new Message("user", message)]
    : [new Message("user", message)];

  try {
    // Use multi-llm-ts complete() as intended
    const response = await eng.engine.complete(msgs) as any;

    let text = response?.content || "";
    // Fallback for thinking models: use underlying client
    if (!text && (eng.engine as any).client) {
      const systemMsg = msgs.find((m: any) => m.role === "system");
      const chatMsgs = msgs.filter((m: any) => m.role !== "system");
      const raw = await (eng.engine as any).client.messages.create({
        model: eng.model,
        max_tokens: 8192,
        system: systemMsg?.content,
        messages: chatMsgs.map((m: any) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content })),
      });
      text = raw.content?.filter((b: any) => b.type === "text").map((b: any) => b.text).join("") || "No response";
    }
    return text || "No response";
  } catch (error) {
    console.error("Chat mode error:", error);
    throw error;
  }
}

/**
 * Handle task mode - tool-calling interaction
 */
export async function handleTaskMode(
  message: string,
  history?: Array<{ role: string; content: string }>
): Promise<string> {
  return handleChatMode(message, history);
}

/**
 * Stream response
 */
export async function* streamModeResponse(
  message: string,
  mode: InteractionMode,
  history?: Array<{ role: string; content: string }>
): AsyncGenerator<string, void, unknown> {
  const response = await handleChatMode(message, history);
  yield response;
}