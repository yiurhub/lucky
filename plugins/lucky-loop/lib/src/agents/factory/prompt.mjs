import { getSession } from "../../services/session/config.mjs";
import "../../services/session/index.mjs";
import { buildPersonaPrompt } from "../../services/persona/persona.mjs";
import { buildRoster, renderRosterBlock } from "../coordinator/team/roster.mjs";
import { wireTeamRoster } from "../coordinator/team/index.mjs";
import { buildCoreSystemPrompt } from "../core/system-prompt.mjs";
import { getPlan, getPlanFilePath } from "../../utils/plans.mjs";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
//#region src/agents/factory/prompt.ts
/** System-prompt assembly. Composes the template (persona + knowledge +
*  skills + notes + caller + team roster) fresh on every call so the loop's
*  callModel receives a freshly-assembled prompt each turn — CC parity
*  (claude.ts rebuilds the system prompt every turn and lets the Anthropic
*  prompt cache, keyed on the byte-identical prefix, hit naturally via the
*  `cache_control` markers `applyCacheControl` stamps onto the messages).
*  No disk persistence: the prefix is deterministic from its inputs, so a
*  rebuilt prompt is byte-equal to the previous turn's and the provider
*  cache hits without lucky having to store anything. The team roster lists
*  every other registered agent so this one can self-dispatch via the
*  `subagent` tool — empty when this is the only agent. */
const systemPromptTemplate = SystemMessagePromptTemplate.fromTemplate([
	"{core}",
	"{project_context}",
	"<caller>\n{caller}\n</caller>",
	"{persona}",
	"{knowledge_context}",
	"{skills}",
	"{team}",
	"{notes_block}",
	"{env}"
].join("\n\n"));
/** Hermes `context_compressor.py` compacted-note — appended to the system
*  prompt on the first turn after a compaction. Verbatim wording (lucky's
*  memory files are the same MEMORY.md / USER.md names). */
const COMPACTED_NOTE = "[Note: Some earlier conversation turns have been compacted into a handoff summary to preserve context space. The current session state may still reflect earlier work, so build on that summary and state rather than re-doing work. Your persistent memory (MEMORY.md, USER.md) remains fully authoritative regardless of compaction.]";
async function buildSystemPrompt(sessionId, personaId, caller, selfName, compacted = false, cwd, mode) {
	let knowledge = "", skills = "";
	try {
		const { loadKnowledgeContext } = await import("../../services/memory/knowledge.mjs");
		knowledge = await loadKnowledgeContext();
	} catch {}
	try {
		const { loadAll } = await import("../../services/skills/skill.mjs");
		skills = await loadAll();
	} catch {}
	const persona = await buildPersonaPrompt(personaId, sessionId);
	let notesBlock = "";
	try {
		const { buildPromptBlock, ensureNotesDir } = await import("../../services/memory/memory-notes.mjs");
		ensureNotesDir();
		notesBlock = buildPromptBlock(sessionId) ?? "";
	} catch {}
	let team = "";
	try {
		await wireTeamRoster();
		const { listAgents, findAgentBySession } = await import("../core/registry.mjs");
		const self = selfName ?? findAgentBySession(sessionId)?.name ?? "main";
		const entries = await buildRoster(self, listAgents);
		team = renderRosterBlock(entries);
	} catch {}
	const core = buildCoreSystemPrompt();
	const effectiveCwd = cwd ?? (await getSession(sessionId).catch(() => null))?.config?.cwd ?? process.cwd();
	const env = `Here is useful information about the environment you are running in:\n<env>\nToday's date is ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.\nWorking directory: ${effectiveCwd}\nPlatform: ${process.platform}\n</env>`;
	let projectContext = "";
	try {
		const { loadProjectContext } = await import("../core/project-context.mjs");
		projectContext = await loadProjectContext(effectiveCwd);
	} catch {}
	const msg = await systemPromptTemplate.format({
		core,
		project_context: projectContext,
		persona,
		knowledge_context: knowledge,
		skills,
		team,
		notes_block: notesBlock,
		env,
		caller: caller ?? ""
	});
	let planBlock = "";
	if (mode === "plan") try {
		const planPath = getPlanFilePath(sessionId);
		planBlock = `\n\n# Plan mode\n\nPlan mode is active. The user indicated that they do not want you to execute yet — you MUST NOT make any edits (with the exception of the plan file below), run any non-readonly tools (including changing configs or making commits), or otherwise make any changes to the system. This supersedes any other instructions you have received.\n\n${await getPlan(sessionId) ? `A plan file already exists at ${planPath}. You can read it and make incremental edits using the edit tool.` : `No plan file exists yet. You should create your plan at ${planPath} using the write tool.`}\n\nExplore the codebase with read-only tools to understand the task, then write your plan to the file above. When the plan is complete and unambiguous, call exit_plan_mode to request user approval. Do NOT use ask to ask whether the plan is okay — exit_plan_mode is how you request approval. If you have unresolved questions about requirements or approach, use ask first, then exit_plan_mode.`;
	} catch {}
	return msg.content + (compacted ? `\n\n${COMPACTED_NOTE}` : "") + planBlock;
}
//#endregion
export { buildSystemPrompt };
