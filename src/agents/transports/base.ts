import type { BaseMessage } from '@langchain/core/messages';

/**
 * Provider transport — owns the message data-path for one provider config
 * `api` family. Mirrors hermes-agent's `ProviderTransport`
 * (agent/transports/base.py: convert_messages → convert_tools → build_kwargs
 * → normalize_response) but deliberately thinner: LangChain's ChatOpenAI /
 * ChatAnthropic already perform client construction, tool conversion,
 * response normalization, streaming, and retry, so a lucky transport owns
 * ONLY the gap LangChain leaves open — preparing checkpointed messages so
 * the target adapter's converter accepts them. Wire a new transport here
 * (and register it in registry.ts) when adding a provider `api` family that
 * LangChain's default conversion doesn't already cover.
 */
export interface ProviderTransport {
  /** Config `api` mode this transport serves (e.g. "openai", "anthropic-messages"). */
  readonly apiMode: string;
  /** Return messages shaped for this provider's LangChain adapter. Must be
   *  pure — the input is the live checkpoint state and must not be mutated;
   *  return the same array reference when nothing needed changing so the
   *  hot path allocates nothing. */
  prepareMessages(messages: BaseMessage[]): BaseMessage[];
}
