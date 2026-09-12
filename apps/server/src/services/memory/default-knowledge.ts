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
    'Curated long-term memory, stored in the dsh lucky_memory domain. Tool: memory (add / replace / remove, or one atomic batch via operations), with targets memory (agent notes) and user (user profile). Entries are injected into every future turn as a <notes> block, so keep them compact and high-signal.',
  skills:
    "Reusable agent behaviors. User-installed skills live at ~/.lucky/skills/<name>/SKILL.md. All registered skills merge into one metadata-only <available_skills> index (name + description). Format: YAML frontmatter + markdown body; full bodies are NOT pre-loaded. To follow a skill's workflow, call the `skill` tool with its name - it returns the SKILL.md markdown body as the tool result. Marketplace: skills.sh (https://skills.sh).",
};
