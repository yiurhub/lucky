/** LLM factory — builds the OpenAI/Anthropic client + binds the per-model
 *  token budget + AbortSignal. Called once at init (`createLLM(true/false)`
 *  for stream/no-stream variants) and again per-call inside the compaction
 *  path (which uses its own client, bypassing the loop's chat client). */
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { loadConfig } from "@/config/index.js";
import { getEffectiveProvider, getEffectiveModelConfig } from "@/services/providers/providers.js";
import { resolveModelId } from "../runtime/model-resolver.js";
import { resolveAppliedEffort, effortToOpenAI, effortToAnthropicBudget } from "../runtime/effort.js";
import { getSession } from "@/services/session/sessions.js";
import { installUsageFetch } from "../query/raw-usage-capture.js";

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
  // Effort forwarding is opt-in per model (ModelSchema.effort). When the model
  // declares support, forward the session's resolved effort as the provider's
  // native param: OpenAI `reasoning_effort` (max clamped to high - the API has
  // no max), Anthropic `thinking` budget (capped under max_tokens). Models
  // without the flag store/display effort but skip forwarding, so a model that
  // rejects the param never 400s a turn. `resolveAppliedEffort` applies the
  // CLAUDE_CODE_EFFORT_LEVEL env chain — env `auto`/`unset` (undefined) sends
  // no param at all.
  const effortOpts: Record<string, unknown> = {};
  if (modelInfo!.model.effort !== false) {
    const session = sessionId ? await getSession(sessionId) : null;
    const level = resolveAppliedEffort(session?.config.effort);
    if (level && provider!.api.startsWith("openai") && provider!.api !== "ollama") {
      effortOpts.reasoning_effort = effortToOpenAI(level);
    } else if (level && provider!.api === "anthropic-messages" && maxTokens && maxTokens > 2048) {
      effortOpts.thinking = { type: "enabled", budget_tokens: Math.min(effortToAnthropicBudget(level), maxTokens - 1024) };
    }
  }
  if (provider!.api.startsWith("openai") || provider!.api === "ollama") {
    // streamUsage makes the OpenAI-compatible stream emit a trailing usage
    // chunk so the checkpointed AIMessage carries usage_metadata — without it
    // every streaming turn (the main chat path) records zero tokens. Ollama
    // skips it: older builds reject stream_options.
    const streamUsage = streaming && provider!.api !== "ollama";
    return new ChatOpenAI({ apiKey: provider!.apiKey || "not-needed", model: modelInfo!.model.id, maxTokens, ...baseConfig, streaming, streamUsage, signal, ...effortOpts } as any);
  }
  // For Anthropic, `signal` is plumbed at the top level so per-call
  // invokes abort; `clientOptions.signal` only governs the underlying
  // SDK client's lifecycle (transport teardown), not in-flight calls.
  // `fetch` taps the SSE stream so the raw `input_tokens`/`cache_*` survive —
  // LangChain's streaming usage_metadata zeroes them for Anthropic-compat
  // providers (see query/raw-usage-capture.ts).
  // authToken: null — the SDK otherwise falls back to ANTHROPIC_AUTH_TOKEN
  // from the environment (cc-switch injects one for its own proxy) and sends
  // a stale Bearer header alongside our X-Api-Key; Anthropic-compat endpoints
  // validate Authorization first, so the env token wins and every call 401s.
  return new ChatAnthropic({ apiKey: provider!.apiKey, authToken: null, model: modelInfo!.model.id, maxTokens, clientOptions: { baseURL: provider!.baseUrl, fetch: installUsageFetch() }, streaming, signal, ...baseConfig, ...effortOpts } as any);
}