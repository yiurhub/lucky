import logger, { init_logger } from "../../utils/logger.mjs";
import { extractToolMeta } from "../runtime/tool-meta.mjs";
import { toolMeta } from "./tool.mjs";
import { dirname, join } from "path";
import "zod";
import { tool } from "langchain";
import fg from "fast-glob";
import { fileURLToPath, pathToFileURL } from "url";
//#region src/agents/core/tool-registry.ts
init_logger();
const log = logger("tools");
const SELF_DIR = dirname(fileURLToPath(import.meta.url));
const tools = [];
let builtinToolsLoaded = false;
async function initBuiltinTools() {
	if (builtinToolsLoaded) return;
	builtinToolsLoaded = true;
	const pattern = join(SELF_DIR, "..", "tools", "**", "*.tool.ts").replace(/\\/g, "/");
	const files = await fg(pattern, { absolute: true });
	const seen = /* @__PURE__ */ new Set();
	for (const file of files.sort()) try {
		const mod = await import(pathToFileURL(file).href);
		for (const value of Object.values(mod)) if (value && typeof value === "object" && "name" in value && "schema" in value && typeof value.invoke === "function" && !seen.has(value.name)) {
			tools.push(value);
			seen.add(value.name);
		}
	} catch (e) {
		log.warn({
			file,
			err: e?.message
		}, "failed to load tool file");
	}
	log.info({
		count: tools.length,
		files: files.length
	}, "builtin tools loaded");
}
function wrapAsPassthrough(def) {
	const { name, description, schema } = extractToolMeta(def);
	return tool(async () => `${name} (executed client-side via SSE)`, {
		name,
		description,
		schema
	});
}
//#endregion
export { initBuiltinTools, toolMeta, tools, wrapAsPassthrough };
