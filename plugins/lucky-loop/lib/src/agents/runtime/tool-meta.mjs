import { z } from "zod";
//#region src/agents/runtime/tool-meta.ts
/** Normalize the two shapes Provider frontends send for a tool spec —
*  OpenAI-compatible (`function: { name, description, parameters }`) and
*  Anthropic-compatible (top-level `name`, `description`, `input_schema`)
*  — into one canonical `{ name, description, schema }` triple.
*
*  `function`-keyed fields win when both are present (matches both
*  LangChain's ChatOpenAI tool-binding output and the live2d renderer's
*  primary shape). Throws when neither shape supplies a name — silently
*  forwarding a tool without a name would surface as a confusing 400
*  from the provider mid-conversation. */
function extractToolMeta(def) {
	const name = def.function?.name ?? def.name;
	if (!name) throw new Error("wrapAsPassthrough: tool name is required");
	return {
		name,
		description: def.function?.description ?? def.description ?? "",
		schema: def.function?.parameters ?? def.input_schema ?? z.any()
	};
}
//#endregion
export { extractToolMeta };
