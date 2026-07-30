import { getEffectiveModelConfig, getEffectiveProvider } from "@/services/providers/providers.js";
import type { ProviderTransport } from "./base.js";
import { getTransport } from "./registry.js";

export type { ProviderTransport } from "./base.js";
export { getTransport } from "./registry.js";

/** Resolve the transport for a "provider/modelId" spec via the provider's
 *  config `api` mode. The single resolution path — createLLM picks the
 *  LangChain adapter from the same field, so the transport and the adapter
 *  never disagree on a provider family. */
export function getTransportForModel(modelId: string): ProviderTransport {
  const info = getEffectiveModelConfig(modelId);
  const provider = info ? getEffectiveProvider(info.provider) : undefined;
  return getTransport(provider?.api ?? "");
}
