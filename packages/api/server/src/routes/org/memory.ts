/** Memory graph API — raw material for the console's memory-graph panel.
 *  The curated notes are lucky's own markdown files under ~/.lucky/memory
 *  (USER.md for the shared profile, <sid>/MEMORY.md for one session), the
 *  knowledge section is its flat-file base, and persona cards come from
 *  ~/.lucky/characters/<id>/persona.json. Every read handler is mtime-cached
 *  off those files and serialised once per miss. */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Hono } from 'hono'
import { cachedJsonString } from '@lucky/bootstrap/cache.js'
import { getActiveSessionId } from '@lucky/session/index.js'
import { getLuckyDir } from '@lucky/home-paths'
import { getSessionPersona } from '@lucky/persona/persona.js'
import type { PersonaCard } from '@lucky/settings'
import { knowledgeGraph, type KnowledgeGraph } from '@lucky/memory'
import { entriesChars, ENTRY_LIMITS, notesFile, readEntries } from '@lucky/memory'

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

/** Persona cards for the graph anchors — persona.json parsed so the node
 *  preview shows the real persona (character / traits / backstory), not an
 *  id+name shell. Directories without a readable persona.json are skipped. */
async function listPersonas(): Promise<PersonaCard[]> {
  let dirs
  try {
    dirs = await readdir(CHARACTERS_DIR, { withFileTypes: true })
  } catch {
    return []
  }
  const out: PersonaCard[] = []
  for (const d of dirs) {
    if (!d.isDirectory()) continue
    try {
      const p = JSON.parse(await readFile(join(CHARACTERS_DIR, d.name, 'persona.json'), 'utf-8')) as {
        name?: unknown
        character?: unknown
        traits?: unknown
        backstory?: unknown
      }
      out.push({
        id: d.name,
        name: typeof p.name === 'string' ? p.name : d.name,
        ...(typeof p.character === 'string' && p.character ? { character: p.character } : {}),
        ...(Array.isArray(p.traits)
          ? { traits: p.traits.filter((t): t is string => typeof t === 'string' && t !== '') }
          : {}),
        ...(typeof p.backstory === 'string' && p.backstory ? { backstory: p.backstory } : {}),
      })
    } catch {
      /* unreadable persona — skip */
    }
  }
  return out
}

const app = new Hono()

app.get('/graph', async (c) => {
  // The agent's notes are per session: the caller names one, else the active
  // session answers, else the documented default thread.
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
      CONFIG_FILE,
      CHARACTERS_DIR,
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
        personas: await listPersonas(),
      }
    },
  )
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

export default app
