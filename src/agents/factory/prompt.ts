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
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import { buildPersonaPrompt } from "@/services/persona/persona.js";
import { getSession } from "@/services/session/index.js";
import { buildRoster, renderRosterBlock, wireTeamRoster } from "../coordinator/team/index.js";
import { buildCoreSystemPrompt } from "../core/system-prompt.js";
import { getPlan, getPlanFilePath } from "@/utils/plans.js";

// {core} is the fused CC+Hermes agent "operating system" (capabilities +
// behavior + tone); it leads the prompt, ahead of the roleplay <persona>
// layer. Computed once via buildCoreSystemPrompt() (pure/static) so the
// prefix stays byte-stable across turns.
const systemPromptTemplate = SystemMessagePromptTemplate.fromTemplate(
  ["{core}", "{project_context}", "<caller>\n{caller}\n</caller>", "{persona}", "{knowledge_context}", "{skills}", "{team}", "{notes_block}", "{provider_block}", "{env}"].join("\n\n")
);

/** System prompt for a read-only viewer (the session-detail system tab):
 *  the same fresh-assembly path the live turn takes. No on-disk prompt
 *  cache — CC reassembles on every read. */
export async function getSystemPromptForSession(sid: string, personaId: string): Promise<string> {
  return buildSystemPrompt(sid, personaId);
}

/** Hermes `context_compressor.py` compacted-note — appended to the system
 *  prompt on the first turn after a compaction. Verbatim wording (lucky's
 *  memory files are the same MEMORY.md / USER.md names). */
const COMPACTED_NOTE =
  "[Note: Some earlier conversation turns have been compacted into a handoff summary to preserve context space. The current session state may still reflect earlier work, so build on that summary and state rather than re-doing work. Your persistent memory (MEMORY.md, USER.md) remains fully authoritative regardless of compaction.]";

export async function buildSystemPrompt(sessionId: string, personaId: string, caller?: string, selfName?: string, compacted = false, cwd?: string, mode?: string): Promise<string> {
  let knowledge = "", skills = "";
  try { const { loadKnowledgeContext } = await import("@/services/memory/knowledge.js"); knowledge = await loadKnowledgeContext(); } catch {}
  try { const { loadAll } = await import("@/services/skills/skill.js"); skills = await loadAll(); } catch {}
  const persona = await buildPersonaPrompt(personaId, sessionId);
  let notesBlock = "";
  try {
    const { buildPromptBlock, ensureNotesDir } = await import("@/services/memory/memory-notes.js");
    ensureNotesDir();
    notesBlock = buildPromptBlock(sessionId) ?? "";
  } catch {}
  let providerBlock = "";
  try {
    const { fireSystemPromptBlock } = await import("@/services/providers/memory/hooks.js");
    providerBlock = await fireSystemPromptBlock({ sessionId });
  } catch {}
  // Team roster (Claude Code subagent model): list the OTHER registered
  // agents so this one can self-dispatch without a user @mention. The
  // roster logic now lives in coordinator/team — this call site just feeds
  // the registry getter in and renders the XML block. Computed fresh each
  // turn from the in-memory registry (one-time prompt-cache miss on add/
  // remove).
  //
  // Self identity is derived from the session when the caller didn't pass
  // one — a non-main agent chatting via /chat must NOT default to "main",
  // or its model believes it IS main and @main is treated as itself.
  let team = "";
  try {
    await wireTeamRoster();
    const { listAgents, findAgentBySession } = await import("@/agents/core/registry.js");
    const self = selfName ?? findAgentBySession(sessionId)?.name ?? "main";
    const entries = await buildRoster(self, listAgents);
    team = renderRosterBlock(entries);
  } catch {}

  const core = buildCoreSystemPrompt();
  // CC env-block parity: the effective cwd (explicit > session cwd > process
  // cwd) anchors both the tools and the prompt's Working directory line.
  const effectiveCwd = cwd ?? (await getSession(sessionId).catch(() => null))?.config?.cwd ?? process.cwd();
  // CC `getUserContext` parity (context.ts): the model needs today's date.
  // Date-only (day granularity) keeps the prompt byte-stable within a day —
  // one cache miss at midnight, negligible.
  const today = new Date().toISOString().slice(0, 10);
  const env = `Here is useful information about the environment you are running in:\n<env>\nToday's date is ${today}.\nWorking directory: ${effectiveCwd}\nPlatform: ${process.platform}\n</env>`;
  // P0 (O03): project instruction files (AGENTS.md/CLAUDE.md/.cursorrules) are
  // loaded into the system prompt — CC/Hermes both inject them, lucky only
  // fed them to cron/task jobs.
  let projectContext = "";
  try {
    const { loadProjectContext } = await import("@/agents/core/project-context.js");
    projectContext = await loadProjectContext(effectiveCwd);
  } catch { /* best-effort — no project context is not fatal */ }

  const msg = await systemPromptTemplate.format({
    core,
    project_context: projectContext,
    persona,
    knowledge_context: knowledge,
    skills,
    team,
    notes_block: notesBlock,
    provider_block: providerBlock,
    env,
    caller: caller ?? "",
  });
  // Plan mode (CC `messages.ts` plan-mode system message parity): when the
  // turn runs in plan mode, append the read-only constraint + the live plan
  // file path so the model writes the plan to the file then calls
  // exit_plan_mode. The "supersedes any other instructions" clause keeps
  // precedence even though it lands at the tail of the system prompt.
  let planBlock = "";
  if (mode === "plan") {
    try {
      const planPath = getPlanFilePath(sessionId);
      const existing = await getPlan(sessionId);
      const fileLine = existing
        ? `A plan file already exists at ${planPath}. You can read it and make incremental edits using the edit tool.`
        : `No plan file exists yet. You should create your plan at ${planPath} using the write tool.`;
      planBlock = `\n\n# Plan mode\n\nPlan mode is active. The user indicated that they do not want you to execute yet — you MUST NOT make any edits (with the exception of the plan file below), run any non-readonly tools (including changing configs or making commits), or otherwise make any changes to the system. This supersedes any other instructions you have received.\n\n${fileLine}\n\nExplore the codebase with read-only tools to understand the task, then write your plan to the file above. When the plan is complete and unambiguous, call exit_plan_mode to request user approval. Do NOT use ask to ask whether the plan is okay — exit_plan_mode is how you request approval. If you have unresolved questions about requirements or approach, use ask first, then exit_plan_mode.`;
    } catch { /* best-effort — plan block is non-critical */ }
  }
  return (msg.content as string) + (compacted ? `\n\n${COMPACTED_NOTE}` : "") + planBlock;
}
