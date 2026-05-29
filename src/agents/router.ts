import { loadConfig, getProviderConfig, getModelConfig } from "@/config/index.js";

export type InteractionMode = "chat" | "task";

export interface RoutingDecision {
  mode: InteractionMode;
  confidence: number;
  reasoning: string;
}

async function getAnthropicClient() {
  const config = loadConfig();
  const modelInfo = getModelConfig(config.defaults?.model?.primary || "");
  if (!modelInfo) return null;
  const provider = getProviderConfig(modelInfo.provider);
  if (!provider) return null;
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  return {
    client: new Anthropic({ apiKey: provider.apiKey, ...(provider.baseUrl ? { baseURL: provider.baseUrl } : {}) }),
    model: modelInfo.model.id,
  };
}

export async function routeMessage(
  message: string, history?: Array<{ role: string; content: string }>
): Promise<RoutingDecision> {
  const c = await getAnthropicClient();
  if (!c) return { mode: "chat", confidence: 0.5, reasoning: "No model" };

  try {
    const prompt = `Router: decide "chat" or "task". chat=conversational, task=tool/execution.\nMessage: ${message}\nReply JSON: {"mode":"chat"|"task","confidence":0.0-1.0}`;
    const raw = await c.client.messages.create({ model: c.model, max_tokens: 200, messages: [{ role: "user", content: prompt }] });
    const text = raw.content?.filter((b: any) => b.type === "text").map((b: any) => b.text).join("") || "";
    const m = text.match(/\{[^}]+\}/);
    if (m) {
      const p = JSON.parse(m[0]);
      return { mode: p.mode === "task" ? "task" : "chat", confidence: p.confidence || 0.5, reasoning: p.reasoning || "" };
    }
  } catch (e) { console.error("Router error:", e); }

  const taskKw = ["write", "read", "file", "code", "execute", "run", "search", "create", "delete", "build", "git", "commit"];
  const score = taskKw.filter(k => message.toLowerCase().includes(k)).length;
  return { mode: score >= 2 ? "task" : "chat", confidence: 0.6, reasoning: score >= 2 ? "Task keywords" : "Default chat" };
}

export async function handleChatMode(
  message: string, history?: Array<{ role: string; content: string }>
): Promise<string> {
  const c = await getAnthropicClient();
  if (!c) return "No model";
  const msgs: any[] = history ? history.map(h => ({ role: h.role === "assistant" ? "assistant" : "user", content: h.content })) : [];
  msgs.push({ role: "user", content: message });
  try {
    const raw = await c.client.messages.create({ model: c.model, max_tokens: 8192, messages: msgs });
    return raw.content?.filter((b: any) => b.type === "text").map((b: any) => b.text).join("") || "No response";
  } catch (e) { throw e; }
}

export async function handleTaskMode(
  message: string, history?: Array<{ role: string; content: string }>
): Promise<string> {
  return handleChatMode(message, history);
}

export async function* streamModeResponse(
  message: string, mode: InteractionMode, history?: Array<{ role: string; content: string }>
): AsyncGenerator<string, void, unknown> {
  yield await handleChatMode(message, history);
}
