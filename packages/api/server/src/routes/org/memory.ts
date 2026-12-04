/** Memory graph API — raw material for the console's memory-graph panel.
 *  The curated notes are lucky's own markdown files under ~/.lucky/memory
 *  (USER.md for the shared profile, <sid>/MEMORY.md for one session), the
 *  knowledge section is its flat-file base, and persona cards come from
 *  ~/.lucky/characters/<id>/persona.json. Every read handler is mtime-cached
 *  off those files and serialised once per miss. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Hono } from 'hono'
import { cachedJsonString, invalidate } from '@lucky/bootstrap/cache.js'
import { getActiveSessionId } from '@lucky/session/active.js'
import { getLuckyDir } from '@lucky/home-paths'
import { getSessionPersona } from '@lucky/persona'
import type { PersonaCard } from '@lucky/settings'
import type { DistilledMemory } from '@lucky/memory'
import { knowledgeGraph, type KnowledgeGraph } from '@lucky/memory'
import {
  buildMemoryLayers,
  distillPrompt,
  entriesChars,
  ENTRY_LIMITS,
  notesFile,
  parseDistilled,
  readDistilled,
  readEntries,

  searchMemoryLayers,
  writeDistilled,
} from '@lucky/memory'
import { getAgentContext } from '@lucky/agent-runtime'
import { getGlobalDefaultModel } from '@lucky/providers'
import { errorMessage } from '@lucky/util-core/errors.js'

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
  distilled: DistilledMemory | null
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

/** One explicit LLM consolidation. The source notes stay untouched; the
 *  result is stored beside them and merged by the layer projection. */
app.post('/distill', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { sessionId?: unknown }
  const sid = typeof body.sessionId === 'string' && body.sessionId
    ? body.sessionId
    : (getActiveSessionId() ?? 'main')
  const charId = (await getSessionPersona(sid)).id
  const layers = await buildMemoryLayers(sid, charId)
  if (layers.atoms.length === 0) return c.json({ error: '没有可整理的记忆原子' }, 400)
  const selection = getGlobalDefaultModel()
  const slash = selection.indexOf('/')
  if (slash <= 0) return c.json({ error: '未配置全局默认模型，无法整理记忆' }, 400)
  const provider = selection.slice(0, slash)
  const model = selection.slice(slash + 1)
  const ctx = await getAgentContext()
  const llm = (ctx as unknown as {
    llm?: {
      stream(options: {
        provider: string
        model: string
        /** The dsh request-routing key; adapters map it to transport metadata
         *  (OpenCode rejects a request without its session header). */
        sessionId?: string
        messages: Array<{ role: 'user'; content: Array<{ type: 'text'; text: string }> }>
        system?: string
        temperature?: number
        maxTokens?: number
      }): AsyncIterable<{
        type: string
        text?: string
        reason?: { kind?: string; failure?: { message?: string } }
      }>
    }
  }).llm
  if (!llm) return c.json({ error: 'dsh LLM runtime unavailable' }, 503)
  try {
    let text = ''
    for await (const chunk of llm.stream({
      provider,
      model,
      sessionId: sid,
      messages: [{ role: 'user', content: [{ type: 'text', text: distillPrompt(layers) }] }],
      system: 'You consolidate memory. Return only the requested JSON.',
      temperature: 0,
      maxTokens: 1200,
    })) {
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      // The adapter reports failures as a terminal finish chunk, not a throw;
      // ignore it and an empty reply reads as "no JSON" no matter the cause.
      if (chunk.type === 'finish' && chunk.reason?.kind === 'error') {
        throw new Error(chunk.reason.failure?.message ?? 'model call failed')
      }
      if (chunk.type === 'finish' && chunk.reason?.kind === 'aborted') {
        throw new Error('model call aborted')
      }
    }
    const result = parseDistilled(text, selection)
    await writeDistilled(sid, result)
    invalidate('memory:graph')
    return c.json(result)
  } catch (e) {
    // The console labels this failure itself; the server reports the cause.
    return c.json({ error: errorMessage(e) }, 502)
  }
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
      join(getLuckyDir(), 'memory', sid, 'distilled.json'),
    ],
    async (): Promise<MemoryGraphBody> => {
      const [user, memory, knowledge, distilled] = await Promise.all([
        readEntries('user', ''),
        readEntries('memory', sid),
        knowledgeGraph(charId),
        readDistilled(sid),
      ])
      return {
        available: true,
        sessionId: sid,
        memory: target(memory, ENTRY_LIMITS.memory),
        user: target(user, ENTRY_LIMITS.user),
        knowledge,
        personas: await personaCard(charId),
        distilled,
      }
    },
  )
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' })
})

export default app
