/** L1/L2/L3 projection of lucky's memory.
 *
 *  L1 atoms are the individual notes/facts; L2 scenes are the source blocks
 *  that own them; L3 is the cross-session USER profile. The projection is
 *  derived from the files that already are the store — no second copy, no
 *  model call. Both the memory_search tool and the console's search route read
 *  the same shape, so a hit can always be traced back to its source. */

import { knowledgeGraph } from './knowledge.js'
import { readEntries } from './notes.js'
import { readDistilled } from './distill.js'

export type MemoryAtomSource = 'memory' | 'user' | 'fact' | 'doc'

export interface MemoryLayerAtom {
  id: string
  layer: 'L1'
  text: string
  source: MemoryAtomSource
  sceneId: string
  sceneTitle: string
}

export interface MemoryLayerScene {
  id: string
  layer: 'L2'
  title: string
  source: string
  atomCount: number
}

export interface MemoryLayers {
  sessionId: string
  atoms: MemoryLayerAtom[]
  scenes: MemoryLayerScene[]
  persona: string[]
}

export interface MemorySearchHit {
  layer: 'L1' | 'L2' | 'L3'
  id: string
  text: string
  source: string
  scene?: string
  score: number
}

export interface MemorySearchResult {
  query: string
  total: number
  hits: MemorySearchHit[]
}

/** Build the three layers for one session and its bound character. */
export async function buildMemoryLayers(sessionId: string, charId = 'lucky'): Promise<MemoryLayers> {
  const [user, memory, knowledge, distilled] = await Promise.all([
    readEntries('user', ''),
    readEntries('memory', sessionId),
    knowledgeGraph(charId),
    readDistilled(sessionId),
  ])
  const atoms: MemoryLayerAtom[] = []
  const scenes: MemoryLayerScene[] = []
  const scene = (id: string, title: string, source: string): void => {
    scenes.push({ id, layer: 'L2', title, source, atomCount: 0 })
  }
  const atom = (source: MemoryAtomSource, sceneId: string, sceneTitle: string, text: string): void => {
    atoms.push({
      id: `l1:${sceneId}:${atoms.length}`,
      layer: 'L1',
      text,
      source,
      sceneId,
      sceneTitle,
    })
    const row = scenes.find(s => s.id === sceneId)
    if (row) row.atomCount += 1
  }

  scene('scene:user', 'USER 画像', 'USER.md')
  user.forEach((text) => { atom('user', 'scene:user', 'USER 画像', text) })

  scene('scene:session', `会话 ${sessionId}`, 'MEMORY.md')
  memory.forEach((text) => { atom('memory', 'scene:session', `会话 ${sessionId}`, text) })

  if (knowledge.facts.length > 0) {
    scene('scene:facts', '角色事实', 'facts.json')
    for (const fact of knowledge.facts) {
      let kv: Record<string, unknown>
      try {
        kv = JSON.parse(fact.content) as Record<string, unknown>
      } catch {
        kv = { [fact.key]: fact.content }
      }
      for (const [k, v] of Object.entries(kv)) {
        atom('fact', 'scene:facts', '角色事实', `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
      }
    }
  }

  for (const doc of knowledge.docs) {
    const id = `scene:doc:${doc.key}`
    scene(id, doc.name || doc.key, doc.key)
    atom('doc', id, doc.name || doc.key, doc.content)
  }

  // A manual LLM consolidation is another read of the same atoms: its scenes
  // stay L2 and its stable facts join the L3 profile.
  if (distilled) {
    distilled.scenes.forEach((item, i) => {
      const id = `scene:distilled:${i}`
      scene(id, item.title, 'distilled.json')
      atom('doc', id, item.title, item.summary)
    })
  }
  const profile = [...new Set([...user, ...(distilled?.profile ?? [])])]
  return { sessionId, atoms, scenes, persona: profile }
}

/** Search all three layers. L1 hits match atom text; L2 hits match a scene
 *  title (an empty score-0 scene is never returned); L3 returns matching USER
 *  profile entries. Results are ranked by query occurrence and capped. */
export function searchMemoryLayers(layers: MemoryLayers, query: string, limit = 8, scope: 'all' | 'memory' | 'user' | 'knowledge' = 'all'): MemorySearchResult {
  const q = query.trim().toLowerCase()
  if (q === '') return { query, total: 0, hits: [] }
  const score = (text: string): number => {
    const lower = text.toLowerCase()
    let n = 0
    let at = lower.indexOf(q)
    while (at >= 0) { n += 1; at = lower.indexOf(q, at + q.length) }
    return n
  }
  const allowed = (source: MemoryAtomSource): boolean =>
    scope === 'all'
    || (scope === 'memory' && (source === 'memory' || source === 'fact' || source === 'doc'))
    || (scope === 'user' && source === 'user')
    || (scope === 'knowledge' && (source === 'fact' || source === 'doc'))
  const hits: MemorySearchHit[] = []
  for (const atom of layers.atoms) {
    if (!allowed(atom.source)) continue
    const s = score(atom.text)
    if (s > 0) hits.push({ layer: 'L1', id: atom.id, text: atom.text, source: atom.sceneId, scene: atom.sceneTitle, score: s })
  }
  for (const scene of layers.scenes) {
    const s = score(scene.title)
    if (s > 0) hits.push({ layer: 'L2', id: scene.id, text: scene.title, source: scene.source, score: s })
  }
  for (let i = 0; i < layers.persona.length; i++) {
    const s = score(layers.persona[i])
    if (s > 0) hits.push({ layer: 'L3', id: `l3:user:${i}`, text: layers.persona[i], source: 'USER.md', score: s })
  }
  hits.sort((a, b) => b.score - a.score || a.layer.localeCompare(b.layer))
  return { query, total: hits.length, hits: hits.slice(0, Math.max(1, limit)) }
}
