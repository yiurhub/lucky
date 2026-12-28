/** Default knowledge-doc content seeded into `~/.lucky/knowledge/lucky/` on a
 *  fresh install. The default content lives in this dedicated module and is
 *  imported by the seeding logic in `knowledge.ts`, so the service itself holds
 *  no inline default text - the defaults are data, not behaviour.
 *
 *  `worldview` is intentionally empty: no built-in worldview is imposed, the
 *  user authors their own. Only `facts` carries starter content, because it is
 *  the one doc injected into the system prompt (`loadKnowledgeContext`). */

/** Persona worldview markdown. Empty by default - never seed a worldview. */
export const DEFAULT_WORLDVIEW_MD = ''

/** Example dialogue lines (jsonl). Empty by default. */
export const DEFAULT_DIALOGUES_JSONL = ''

/** Core facts injected into the system prompt as `<knowledge>`. Describes the
 *  on-disk layout and the memory tool so a fresh agent knows its own
 *  environment without a human-authored knowledge base. Skill discovery and
 *  invocation belong to the agent layer's own skill catalog. */
export const DEFAULT_FACTS: Record<string, string> = {
  docs: 'Knowledge docs: worldview.md (persona worldview), dialogues.jsonl (example dialogues), facts.json (core knowledge).',
  memory:
    "Curated long-term memory — files under ~/.lucky/memory: USER.md is the profile every session shares, <sid>/MEMORY.md one session's own notes. Tool: memory (add / replace / remove, or one atomic batch via operations), targets memory (this session) and user (the shared profile). Entries are injected into every turn of their scope as a <notes> block, so keep them compact and high-signal.",
}

