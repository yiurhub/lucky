import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
//#region src/services/memory/knowledge.ts
init_config();
const KNOWLEDGE_DIR = join(getLuckyDir(), "knowledge");
function catalogPath(charId) {
	return join(KNOWLEDGE_DIR, charId, "catalog.json");
}
async function loadCatalog(charId) {
	try {
		const p = catalogPath(charId);
		return JSON.parse(await readFile(p, "utf-8"));
	} catch {
		return [];
	}
}
async function readDocContent(filePath) {
	try {
		return await readFile(join(KNOWLEDGE_DIR, filePath), "utf-8");
	} catch {
		return "";
	}
}
/** Load concise knowledge for system prompt (facts only, not full docs). */
async function loadKnowledgeContext(charId = "lucky") {
	const docs = await loadCatalog(charId);
	const factsDoc = docs.find((d) => d.filePath.endsWith("facts.json"));
	if (!factsDoc) return "";
	const content = await readDocContent(factsDoc.filePath);
	if (!content) return "";
	const docNames = docs.filter((d) => d.id !== factsDoc.id).map((d) => d.name).join(", ");
	return `<knowledge>\n${content}${docNames ? `\nAvailable knowledge docs (use read tool: ~/.lucky/knowledge/${charId}/<name>): ${docNames}` : ""}\n</knowledge>`;
}
//#endregion
export { loadKnowledgeContext };
