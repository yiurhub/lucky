import type { ProviderTransport } from "./base.js";
import { openaiTransport } from "./openai.js";
import { anthropicTransport } from "./anthropic.js";

/**
 * api-mode → transport registry. A provider's config `api` field selects the
 * transport; new provider families register an entry here alongside a module
 * under transports/. OpenAI-compatible modes share the ChatOpenAI adapter
 * and the same message prep, so any unmatched mode falls through to the
 * openai transport as the default — the common case, since most providers
 * expose an OpenAI-compatible endpoint.
 */
const REGISTRY: Array<{ match: RegExp; transport: ProviderTransport }> = [
  { match: /^anthropic/i, transport: anthropicTransport },
];

/** Resolve the transport for a provider `api` mode. Defaults to the
 *  OpenAI-compatible transport when nothing matches. */
export function getTransport(apiMode: string): ProviderTransport {
  for (const entry of REGISTRY) if (entry.match.test(apiMode)) return entry.transport;
  return openaiTransport;
}
