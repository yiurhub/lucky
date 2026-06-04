/**
 * Router — thin convenience layer over the agent for serve/CLI/TUI consumers.
 * The agent graph handles routing internally via ReAct + StateGraph edges.
 * This module only provides simple entry points that delegate to the graph.
 */
import { initAgent, invoke, type StreamChunk } from "@/agents/index.js";

export type InteractionMode = "chat" | "task";

export interface RoutingDecision {
  mode: InteractionMode;
}

export async function routeMessage(): Promise<RoutingDecision> {
  // All messages go through the same graph. Task vs chat routing
  // is handled by the caller setting InvokeOptions.task.
  return { mode: "chat" };
}

export async function handleChatMode(
  message: string,
  sessionId: string,
  history?: Array<{ role: string; content: string }>,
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
  history?: Array<{ role: string; content: string }>,
): AsyncGenerator<StreamChunk, void, unknown> {
  await initAgent();
  const gen = (await invoke(message, { sessionId, streaming: true })) as AsyncGenerator<StreamChunk>;
  for await (const chunk of gen) {
    yield chunk; // Pass through all chunk types — caller filters what it needs
  }
}
