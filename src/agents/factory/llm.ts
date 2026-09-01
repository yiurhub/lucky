/** LLM factory — builds the OpenAI/Anthropic client + binds the per-model
 *  token budget + AbortSignal. Called once at init (`createLLM(true/false)`
 *  for stream/no-stream variants) and again per-call inside the compaction
 *  path (which uses its own client, bypassing the loop's chat client). */
import { ChatOpenAI } from '@langchain/openai';
import { ChatAnthropic } from '@langchain/anthropic';
import Anthropic from '@anthropic-ai/sdk';
import { loadConfig } from '@/config/index.js';
import { getEffectiveProvider, getEffectiveModelConfig } from '@/services/providers/providers.js';
import { resolveModelId } from '../runtime/model-resolver.js';
import { resolveAppliedEffort, effortToOpenAI, effortToAnthropicBudget } from '../runtime/effort.js';
import { getSession } from '@/services/session/sessions.js';
import { installUsageFetch } from '../query/raw-usage-capture.js';

/** cc-switch UniversalProviderFormModal.tsx:154 verbatim — 确保 base_url 以 /v1 结尾
 *  （OpenAI 兼容 API）：endsWith("/v1") 原样返回，否则剥尾斜杠后追加 `/v1`。 */
function openaiBaseURL(baseUrl: string): string {
  return baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl.replace(/\/+$/, '')}/v1`;
}

export async function createLLM(
  streaming: boolean,
  sessionId?: string,
  signal?: AbortSignal,
  overrideModelId?: string
) {
  const config = loadConfig();
  const modelId =
    overrideModelId || (await resolveModelId(sessionId, config.defaults?.model?.primary || '', getSession));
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
    if (level && provider!.api === 'openai_chat') {
      effortOpts.reasoning_effort = effortToOpenAI(level);
    } else if (level && provider!.api === 'anthropic' && maxTokens && maxTokens > 2048) {
      effortOpts.thinking = {
        type: 'enabled',
        budget_tokens: Math.min(effortToAnthropicBudget(level), maxTokens - 1024),
      };
    }
  }
  if (provider!.api === 'openai_responses' || provider!.api === 'gemini_native') {
    // cc-switch serves both formats through its local proxy's wire conversion;
    // lucky calls providers directly and ships no converter — fail loud with
    // the fix instead of silently speaking the wrong protocol.
    throw new Error(
      provider!.api === 'openai_responses'
        ? `lucky 未接入 OpenAI Responses 客户端：provider "${modelInfo!.provider}" 的 apiFormat 为 openai_responses，请改为 openai_chat 或换用支持的端点`
        : `lucky 未接入 Gemini Native 客户端：provider "${modelInfo!.provider}" 的 apiFormat 为 gemini_native，请改为 openai_chat（Gemini 的 OpenAI 兼容端点）或 anthropic`
    );
  }
  if (provider!.api === 'openai_chat') {
    // streamUsage makes the OpenAI-compatible stream emit a trailing usage
    // chunk so the checkpointed AIMessage carries usage_metadata — without it
    // every streaming turn (the main chat path) records zero tokens.
    const streamUsage = streaming;
    return new ChatOpenAI({
      apiKey: provider!.apiKey || 'not-needed',
      model: modelInfo!.model.id,
      maxTokens,
      ...baseConfig,
      configuration: { baseURL: openaiBaseURL(provider!.baseUrl) },
      streaming,
      streamUsage,
      signal,
      ...effortOpts,
    } as any);
  }
  // For Anthropic, `signal` is plumbed at the top level so per-call
  // invokes abort; `clientOptions.signal` only governs the underlying
  // SDK client's lifecycle (transport teardown), not in-flight calls.
  // `fetch` taps the SSE stream so the raw `input_tokens`/`cache_*` survive —
  // LangChain's streaming usage_metadata zeroes them for Anthropic-compat
  // providers (see query/raw-usage-capture.ts).
  // Auth slot follows the provider's apiKeyField (cc-switch parity):
  // ANTHROPIC_API_KEY (default) → x-api-key with authToken suppressed;
  // ANTHROPIC_AUTH_TOKEN → Authorization Bearer with apiKey nulled. The swap
  // happens inside createClient because ChatAnthropic re-asserts
  // `apiKey: this.apiKey` AFTER spreading clientOptions (and falls back to
  // ANTHROPIC_AUTH_TOKEN from the environment when fields.apiKey is absent —
  // cc-switch injects one for its own proxy), so neither slot can be forced
  // through clientOptions alone. A literal null reaches the SDK
  // (null !== undefined) and suppresses both the header and the env fallback.
  const anthropicAuth =
    provider!.apiKeyField === 'ANTHROPIC_AUTH_TOKEN'
      ? { apiKey: null, authToken: provider!.apiKey }
      : { authToken: null };
  return new ChatAnthropic({
    apiKey: provider!.apiKey,
    model: modelInfo!.model.id,
    maxTokens,
    clientOptions: { baseURL: provider!.baseUrl, fetch: installUsageFetch() },
    createClient: (options: Record<string, unknown>) => new Anthropic({ ...options, ...anthropicAuth }),
    streaming,
    signal,
    ...baseConfig,
    ...effortOpts,
  } as any);
}
