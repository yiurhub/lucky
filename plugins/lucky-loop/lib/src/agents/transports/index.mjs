import { getEffectiveModelConfig, getEffectiveProvider } from "../../services/providers/providers.mjs";
import { getTransport } from "./registry.mjs";
//#region src/agents/transports/index.ts
/** Resolve the transport for a "provider/modelId" spec via the provider's
*  config `api` mode. The single resolution path — createLLM picks the
*  LangChain adapter from the same field, so the transport and the adapter
*  never disagree on a provider family. */
function getTransportForModel(modelId) {
	const info = getEffectiveModelConfig(modelId);
	const provider = info ? getEffectiveProvider(info.provider) : void 0;
	return getTransport(provider?.api ?? "");
}
//#endregion
export { getTransportForModel };
