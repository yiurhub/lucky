/**
 * Router — thin wrapper around LangGraph agent for serve/CLI/TUI.
 * The agent handles routing internally via ReAct pattern.
 */
import { initAgent, invoke, type StreamChunk } from "@/agents/index.js";

export type InteractionMode = "chat" | "task";

export interface RoutingDecision {
  mode: InteractionMode;
  confidence: number;
  reasoning: string;
}

export async function routeMessage(
  message: string,
  _history?: Array<{ role: string; content: string }>,
): Promise<RoutingDecision> {
  const taskKw = [
    "write", "read", "file", "code", "execute", "run",
    "search", "create", "delete", "build", "git", "commit",
  ];
  const score = taskKw.filter((k) => message.toLowerCase().includes(k)).length;
  return {
    mode: score >= 2 ? "task" : "chat",
    confidence: 0.6,
    reasoning: score >= 2 ? "Task keywords" : "Default chat",
  };
}

export async function handleChatMode(
  message: string,
  sessionId: string,
  _history?: Array<{ role: string; content: string }>,
): Promise<string> {
  await initAgent();
  return (await invoke(message, { sessionId, streaming: false })) as string;
}

export async function handleTaskMode(
  message: string,
  sessionId: string,
  history?: Array<{ role: string; content: string }>,
): Promise<string> {
  return handleChatMode(message, sessionId, history);
}

export async function* streamModeResponse(
  message: string,
  sessionId: string,
  _mode: InteractionMode,
  _history?: Array<{ role: string; content: string }>,
): AsyncGenerator<string, void, unknown> {
  await initAgent();
  const gen = (await invoke(message, {
    sessionId,
    streaming: true,
  })) as AsyncGenerator<StreamChunk>;
  for await (const chunk of gen) {
    if (typeof chunk === "string") {
      yield chunk;
    } else if (chunk.type === "token") {
      yield chunk.content;
    }
    // Non-token chunks (tool_start, tool_end, thinking, interrupt)
    // are yielded as-is for the caller to handle
  }
}
