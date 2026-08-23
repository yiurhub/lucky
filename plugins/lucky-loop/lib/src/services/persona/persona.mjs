import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import { getSession } from "../session/config.mjs";
import "../session/sessions.mjs";
import { access, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
//#region src/services/persona/persona.ts
init_config();
init_logger();
const DEFAULT_PERSONA = {
	id: "lucky",
	name: "LUCKY",
	live2d_model: "lucky/model",
	live2d_config: {
		expressions: {},
		idleMotionGroups: [],
		clickActions: {},
		idleTriggerMs: 12e3,
		lipSyncParam: "ParamMouthOpenY"
	}
};
logger("persona");
const CHARS_DIR = join(getLuckyDir(), "characters");
let activeCharId = null;
/** Ensure the built-in `lucky` persona exists on disk. Lazy: only runs
*  when something actually asks for it (the first chat turn, or a
*  persona-switch from a live2d user). The file is written from
*  `DEFAULT_PERSONA` only when it doesn't already exist; any user-edited
*  persona survives subsequent restarts. To roll a default change out,
*  delete `~/.lucky/characters/lucky/persona.json` and let the next
*  lookup recreate it. Other persona ids are untouched here;
*  `writePersona` owns their lifecycle. */
async function ensureDefaultPersona() {
	const luckyDir = join(CHARS_DIR, "lucky");
	await mkdir(luckyDir, { recursive: true });
	const p = join(luckyDir, "persona.json");
	if (await pathExists(p)) return;
	await writeFile(p, JSON.stringify(DEFAULT_PERSONA, null, 2));
	invalidatePersonaCache();
}
let personasCache = null;
async function listPersonas() {
	await ensureDir();
	try {
		const dirStat = await stat(CHARS_DIR);
		if (personasCache && personasCache.mtimeMs === dirStat.mtimeMs) return personasCache.entries;
		const dirs = await readdir(CHARS_DIR, { withFileTypes: true });
		const out = [];
		for (const d of dirs) {
			if (!d.isDirectory()) continue;
			const p = join(CHARS_DIR, d.name, "persona.json");
			if (!await pathExists(p)) continue;
			try {
				out.push({
					...JSON.parse(await readFile(p, "utf-8")),
					id: d.name
				});
			} catch {}
		}
		personasCache = {
			mtimeMs: dirStat.mtimeMs,
			entries: out
		};
		return out;
	} catch {
		return [];
	}
}
function invalidatePersonaCache() {
	personasCache = null;
}
async function getPersona(id) {
	if (id === "lucky") await ensureDefaultPersona();
	return (await listPersonas()).find((p) => p.id === id);
}
async function getActivePersona() {
	return DEFAULT_PERSONA;
}
async function ensureDir() {
	await mkdir(CHARS_DIR, { recursive: true });
}
async function pathExists(p) {
	try {
		await access(p);
		return true;
	} catch {
		return false;
	}
}
async function getSessionPersona(sid) {
	const id = (await getSession(sid))?.config?.persona || activeCharId;
	return id ? await getPersona(id) || DEFAULT_PERSONA : DEFAULT_PERSONA;
}
const template = SystemMessagePromptTemplate.fromTemplate(`<persona>
You are roleplaying as: {name}
{character}
{traits}
{voice}
Always stay in character.
</persona>`);
async function buildPersonaPrompt(personaId, sessionId) {
	const persona = personaId ? await getPersona(personaId) || DEFAULT_PERSONA : sessionId ? await getSessionPersona(sessionId) : await getActivePersona();
	if (!persona) return "";
	return (await template.format({
		name: persona.name,
		character: persona.character ? `## Character\n${persona.character}` : "",
		traits: persona.traits?.length ? `## Personality Traits\n${persona.traits.map((t) => `- ${t}`).join("\n")}` : "",
		voice: persona.voice ? `## Voice\n${persona.voice}` : ""
	})).content;
}
//#endregion
export { DEFAULT_PERSONA, buildPersonaPrompt, ensureDefaultPersona, getActivePersona, getPersona, getSessionPersona, listPersonas };
