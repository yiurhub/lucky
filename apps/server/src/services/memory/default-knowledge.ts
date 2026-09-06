/** Default knowledge-doc content seeded into `~/.lucky/knowledge/lucky/` on a
 *  fresh install. The default content lives in this dedicated module and is
 *  imported by the seeding logic in `knowledge.ts`, so the service itself holds
 *  no inline default text - the defaults are data, not behaviour.
 *
 *  `worldview` is intentionally empty: no built-in worldview is imposed, the
 *  user authors their own. Only `facts` carries starter content, because it is
 *  the one doc injected into the system prompt (`loadKnowledgeContext`). */

/** Persona worldview markdown. Empty by default - never seed a worldview. */
export const DEFAULT_WORLDVIEW_MD = '';

/** Example dialogue lines (jsonl). Empty by default. */
export const DEFAULT_DIALOGUES_JSONL = '';

/** Core facts injected into the system prompt as `<knowledge>`. Describes the
 *  on-disk layout and the memory/skill tools so a fresh agent knows its own
 *  environment without a human-authored knowledge base. */
export const DEFAULT_FACTS: Record<string, string> = {
  workspace:
    'Workspace at ~/.lucky/. Model providers live in the dsh settings (managed via /api/v1/providers and the dsh Models page). Session schedules and jobs are dsh-native (schedule_* / job_* tools). Config at ~/.lucky/config.json.',
  docs: 'Knowledge docs: worldview.md (persona worldview), dialogues.jsonl (example dialogues), facts.json (core knowledge).',
  memory:
    'Local semantic memory. Native notes at ~/.lucky/memory/ (MEMORY.md / USER.md); semantic recall via the dsh memory domain. Tools: memory_add (store), memory_search (semantic recall, topK default 5). Auto-injected into prompts as <memory_context>.',
  skills:
    "Reusable agent behaviors. User-installed skills live at ~/.lucky/skills/<name>/SKILL.md; plugin-contributed skills live in each plugin's own directory. Both merge into the same metadata-only <available_skills> index (name + description + location, ~50-100 tokens per skill). Format: YAML frontmatter + markdown body; full bodies are NOT pre-loaded. To follow a skill's workflow, call the `skill` tool with its name - it returns the SKILL.md markdown body as the tool result. Marketplace: skills.sh (https://skills.sh).",
};
