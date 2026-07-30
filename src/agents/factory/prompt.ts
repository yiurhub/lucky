/** System-prompt assembly. Composes the template (persona + knowledge +
 *  skills + notes + caller + team roster) once per turn so the loop's
 *  callModel receives a fresh prompt on each iteration. The team roster
 *  lists every other registered agent so this one can self-dispatch via
 *  the `subagent` tool — empty when this is the only agent. */
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import { buildPersonaPrompt } from "@/services/persona/persona.js";
import { buildRoster, renderRosterBlock, wireTeamRoster } from "../coordinator/team/index.js";

const systemPromptTemplate = SystemMessagePromptTemplate.fromTemplate(
  ["<caller>\n{caller}\n</caller>", "{persona}", "{knowledge_context}", "{skills}", "{team}", "{notes_block}", "{provider_block}"].join("\n\n")
);

export async function buildSystemPrompt(sessionId: string, personaId: string, caller?: string, selfName = "main"): Promise<string> {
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
  let team = "";
  try {
    await wireTeamRoster();
    const { listAgents } = await import("@/agents/core/registry.js");
    const entries = await buildRoster(selfName, listAgents);
    team = renderRosterBlock(entries);
  } catch {}

  const msg = await systemPromptTemplate.format({
    persona: persona,
    knowledge_context: knowledge,
    skills: skills,
    team,
    notes_block: notesBlock,
    provider_block: providerBlock,
    caller: caller ?? "",
  });
  return msg.content as string;
}