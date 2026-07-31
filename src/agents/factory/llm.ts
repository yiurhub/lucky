/** LLM factory — builds the OpenAI/Anthropic client + binds the per-model
 *  token budget + AbortSignal. Called once at init (`createLLM(true/false)`
 *  for stream/no-stream variants) and again per-call inside the compaction
 *  path (which uses its own client, bypassing the loop's chat client). */
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { loadConfig } from "@/config/index.js";
import { getEffectiveProvider, getEffectiveModelConfig } from "@/services/providers/providers.js";
import { resolveModelId } from "../runtime/model-resolver.js";
import { getSession } from "@/services/session/sessions.js";

export async function createLLM(streaming: boolean, sessionId?: string, signal?: AbortSignal, overrideModelId?: string) {
  const config = loadConfig();
  const modelId = overrideModelId || await resolveModelId(sessionId, config.defaults?.model?.primary || "", getSession);
  const modelInfo = getEffectiveModelConfig(modelId);
  const provider = getEffectiveProvider(modelInfo!.provider);
  const baseConfig = { configuration: { baseURL: provider!.baseUrl }, timeout: 120_000 };
  // Streaming client honors the configured maxTokens; non-streaming (task/cron) is capped at the
  // SDK's cutoff — max_tokens above it implies a >10min run and is refused. Passing maxTokens
  // explicitly avoids the SDK's tiny default floor for unknown models, which chops large tool-call
  // args mid-output (the "write tool truncated my content" symptom; the tool itself never truncates).
  const maxTokens = streaming ? modelInfo!.model.maxTokens : 21333;
  if (provider!.api.startsWith("openai") || provider!.api === "ollama") {
    // streamUsage makes the OpenAI-compatible stream emit a trailing usage
    // chunk so the checkpointed AIMessage carries usage_metadata — without it
    // every streaming turn (the main chat path) records zero tokens. Ollama
    // skips it: older builds reject stream_options.
    const streamUsage = streaming && provider!.api !== "ollama";
    return new ChatOpenAI({ apiKey: provider!.apiKey || "not-needed", model: modelInfo!.model.id, maxTokens, ...baseConfig, streaming, streamUsage, signal } as any);
  }
  // For Anthropic, `signal` is plumbed at the top level so per-call
  // invokes abort; `clientOptions.signal` only governs the underlying
  // SDK client's lifecycle (transport teardown), not in-flight calls.
  return new ChatAnthropic({ apiKey: provider!.apiKey, model: modelInfo!.model.id, maxTokens, clientOptions: { baseURL: provider!.baseUrl }, streaming, signal, ...baseConfig } as any);
}