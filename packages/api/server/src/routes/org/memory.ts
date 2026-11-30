/** Memory graph API — raw material for the console's memory-graph panel.
 *  The curated notes are lucky's own markdown files under ~/.lucky/memory
 *  (USER.md for the shared profile, <sid>/MEMORY.md for one session), the
 *  knowledge section is its flat-file base, and persona cards come from
 *  ~/.lucky/characters/<id>/persona.json. Every read handler is mtime-cached
 *  off those files and serialised once per miss. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Hono } from 'hono'
import { cachedJsonString } from '@lucky/bootstrap/cache.js'
import { getActiveSessionId } from '@lucky/session/index.js'
import { getLuckyDir } from '@lucky/home-paths'
import { getSessionPersona } from '@lucky/persona'
import type { PersonaCard } from '@lucky/settings'
import { knowledgeGraph, type KnowledgeGraph } from '@lucky/memory'
import { buildMemoryLayers, entriesChars, ENTRY_LIMITS, notesFile, readEntries, searchMemoryLayers } from '@lucky/memory'

export interface MemoryTarget {
  entries: string[]
  charCount: number
  charLimit: number
}

/** The graph payload the console's memory panel reads — declared here (the
 *  route is where the three sources are joined) rather than restated there. */
export interface MemoryGraphBody {
  available: boolean
  sessionId: string
  memory: MemoryTarget
  user: MemoryTarget
  knowledge: KnowledgeGraph
  personas: PersonaCard[]
}

const CHARACTERS_DIR = join(getLuckyDir(), 'characters')
/** The knowledge base is per character: `~/.lucky/knowledge/<charId>/`, where
 *  the charId is the session's persona id — the same key the prompt injection
 *  renders, so the panel shows the base that session actually carries. */
const KNOWLEDGE_DIR = join(getLuckyDir(), 'knowledge')
const CONFIG_FILE = join(getLuckyDir(), 'config.json')

const target = (entries: string[], charLimit: number): MemoryTarget => ({
  entries,
  charCount: entriesChars(entries),
  charLimit,
})

/** The graph's anchor for one character: its persona.json parsed, so the node
 *  preview shows the real persona (character / traits / backstory) rather than
 *  an id+name shell. No anchor when the file is missing or unreadable — the
 *  graph then hangs off the knowledge hub alone. */
async function personaCard(id: string): Promise<PersonaCard[]> {
  try {
    const p = JSON.parse(await readFile(join(CHARACTERS_DIR, id, 'persona.json'), 'utf-8')) as {
      name?: unknown
      character?: unknown
      traits?: unknown
      backstory?: unknown
    }
    return [
      {
        id,
        name: typeof p.name === 'string' ? p.name : id,
        ...(typeof p.character === 'string' && p.character ? { character: p.character } : {}),
        ...(Array.isArray(p.traits)
          ? { traits: p.traits.filter((t): t is string => typeof t === 'string' && t !== '') }
          : {}),
        ...(typeof p.backstory === 'string' && p.backstory ? { backstory: p.backstory } : {}),
      },
    ]
  } catch {
    return []
  }
}

const app = new Hono()

/** Query the L1/L2/L3 projection. The same search the memory_search tool runs,
 *  exposed to the console without a second implementation. */
app.get('/search', async (c) => {
  const sid = c.req.query('session') || getActiveSessionId() || 'main'
  const query = c.req.query('q') ?? ''
  if (query.trim() === '') return c.json({ query, total: 0, hits: [] })
  const limitRaw = Number(c.req.query('limit') ?? '8')
  const limit = Number.isFinite(limitRaw) ? Math.min(20, Math.max(1, Math.trunc(limitRaw))) : 8
  const scopeRaw = c.req.query('scope')
  const scope = scopeRaw === 'memory' || scopeRaw === 'user' || scopeRaw === 'knowledge' ? scopeRaw : 'all'
  const charId = (await getSessionPersona(sid)).id
  const layers = await buildMemoryLayers(sid, charId)
  return c.json(searchMemoryLayers(layers, query, limit, scope))
})

app.get('/graph', async (c) => {
  // The agent's notes are per session: the caller names one, else the active
  // session answers, else the documented default thread. Knowledge follows the
  // same session: the character it is bound to is the character whose base is
  // in the session's prompt.
  const sid = c.req.query('session') || getActiveSessionId() || 'main'
  const charId = (await getSessionPersona(sid)).id
  const body = await cachedJsonString(
    `memory:graph:${sid}`,
    // The config file is in the key because it carries the persona binding the
    // charId resolves through: switching characters moves the base this reads.
    [
      notesFile('user', ''),
      notesFile('memory', sid),
      join(KNOWLEDGE_DIR, charId, 'catalog.json'),
      join(CHARACTERS_DIR, charId, 'persona.json'),
      CONFIG_FILE,
    ],
    async (): Promise<MemoryGraphBody> => {
      const [user, memory, knowledge] = await Promise.all([
        readEntries('user', ''),
        readEntries('memory', sid),
        knowledgeGraph(charId),
      ])
      return {
        available: true,
        sessionId: sid,
        memory: target(memory, ENTRY_LIMITS.memory),
        user: target(user, ENTRY_LIMITS.user),
        knowledge,
        personas: await personaCard(charId),
      }
    },
  )
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

export default app
