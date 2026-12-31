// Layered memory map — the console's read of the L1/L2/L3 memory model.
//
// The model mirrors the L1/L2/L3 shape used by TencentDB Agent Memory and its
// Hermes integration: raw atoms at the bottom, scene blocks in the middle,
// persona/profile at the top. lucky's stores already carry those roles (the
// memory tool's bullet entries, USER.md, knowledge docs/facts, persona cards),
// so the graph is derived here rather than stored twice.
//
// L1 atoms are individual facts/entries; L2 scenes are the source block each
// atom belongs to; L3 is the profile/persona that owns the scenes. Edges only
// express real membership or a shared-token relation — no decorative links.

import type { MemoryGraphBody } from '@lucky/api-server/rpc/org.js'
import { t } from '@lucky/ui-settings-memory/locales.js'

export type MemoryGraphPayload = MemoryGraphBody

export type MemoryLayer = 1 | 2 | 3

export type NodeKind =
  | 'profile'
  | 'persona'
  | 'scene'
  | 'memory'
  | 'user'
  | 'fact'
  | 'doc'
  | 'more'

/** What the detail sidebar renders for a selected node. */
export interface GraphNodeDetail {
  kind: NodeKind
  layer: MemoryLayer
  title: string
  text: string
  meta?: string
  charCount?: number
  charLimit?: number
  /** Persona cards only — rendered as chips above the body text. */
  traits?: string[]
}

export interface GraphNode {
  id: string
  /** Short graph label (sidebar carries the full title). */
  name: string
  kind: NodeKind
  layer: MemoryLayer
  /** Layout coordinates in the graph's 1000 × 640 view. */
  x: number
  y: number
  size: number
  /** Total atoms in this scene, including any collapsed into a `more` node. */
  atomTotal?: number
  detail: GraphNodeDetail
}

export type LinkRelation = 'member' | 'support' | 'relate'

export interface GraphLink {
  source: string
  target: string
  weight: number
  relation: LinkRelation
}

export interface LayerStats {
  /** Every atom in the payload, including the ones collapsed into a `more` node. */
  atoms: number
  scenes: number
  personas: number
}

export interface MemoryGraph {
  nodes: GraphNode[]
  links: GraphLink[]
  layers: LayerStats
  /** Scene ids in display order, for the no-selection rail. */
  sceneIds: string[]
}

export const KIND_LABEL: Record<NodeKind, string> = {
  get profile() { return t('kind.profile') },
  get persona() { return t('kind.persona') },
  get scene() { return t('kind.scene') },
  get memory() { return t('kind.memory') },
  get user() { return t('kind.user') },
  get fact() { return t('kind.fact') },
  get doc() { return t('kind.doc') },
  get more() { return t('kind.more') },
}

export const LAYER_META: Record<MemoryLayer, { label: string; note: string }> = {
  get 3() { return { label: t('layer.3.label'), note: t('layer.3.note') } },
  get 2() { return { label: t('layer.2.label'), note: t('layer.2.note') } },
  get 1() { return { label: t('layer.1.label'), note: t('layer.1.note') } },
}

const GRAPH_W = 1000
const MAX_VISIBLE_ATOMS = 10

/** Connective English tokens too common to link on. */
const STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'you', 'your',
  'our', 'their', 'its', 'not', 'but', 'has', 'have', 'had', 'will', 'can', 'all',
  'use', 'used', 'using', 'when', 'what', 'which', 'into', 'onto', 'per', 'via',
  'any', 'each', 'them', 'they', 'than', 'then',
])

/** Mixed CJK/Latin tokenizer — Latin/digit word chunks plus Chinese 2-grams
 *  (single CJK chars kept as-is). Paths split on punctuation naturally. */
function tokenize(text: string): Set<string> {
  const out = new Set<string>()
  const lower = text.toLowerCase()
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9_-]*/g)) {
    if (m[0].length >= 2 && !STOP.has(m[0])) out.add(m[0])
  }
  for (const m of lower.matchAll(/[一-鿿]+/g)) {
    const s = m[0]
    if (s.length === 1) {
      out.add(s)
      continue
    }
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2))
  }
  return out
}

const truncate = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

const spread = (count: number, left = 130, right = GRAPH_W - 130): number[] => {
  if (count <= 1) return [GRAPH_W / 2]
  const step = (right - left) / (count - 1)
  return Array.from({ length: count }, (_, i) => left + step * i)
}

/** Build the L1→L2→L3 graph. Deterministic; safe on an all-empty payload. */
export function buildGraph(payload: MemoryGraphPayload): MemoryGraph {
  const nodes: GraphNode[] = []
  const links: GraphLink[] = []
  const seenLinks = new Set<string>()
  const link = (
    source: string,
    target: string,
    weight: number,
    relation: LinkRelation,
  ): void => {
    if (source === target) return
    const key = `${source}\u0000${target}\u0000${relation}`
    if (seenLinks.has(key)) return
    seenLinks.add(key)
    links.push({ source, target, weight, relation })
  }

  const persona = payload.personas[0]
  const profile = [...payload.user.entries, ...(payload.distilled?.profile ?? [])]
  const hasProfile = profile.length > 0
  const hasCharacter = payload.personas.length > 0

  // ---- L3: the profile / role that owns the scenes ----
  const l3: string[] = []
  if (hasProfile) {
    l3.push('l3:profile')
    nodes.push({
      id: 'l3:profile',
      name: t('kind.profile'),
      kind: 'profile',
      layer: 3,
      x: hasCharacter ? 380 : 500,
      y: 76,
      size: 32,
      detail: {
        kind: 'profile',
        layer: 3,
        title: t('kind.profile'),
        text: profile.join('\n'),
        meta: t('graph.profileMeta', { count: profile.length }),
        charCount: payload.user.charCount,
        charLimit: payload.user.charLimit,
      },
    })
  }
  if (hasCharacter) {
    l3.push('l3:character')
    nodes.push({
      id: 'l3:character',
      name: persona.name,
      kind: 'persona',
      layer: 3,
      x: hasProfile ? 620 : 500,
      y: 76,
      size: 34,
      detail: {
        kind: 'persona',
        layer: 3,
        title: persona.name,
        text: [persona.character, persona.backstory].filter(Boolean).join('\n\n'),
        meta: t('graph.personaMeta', { id: persona.id }),
        traits: persona.traits,
      },
    })
  }
  // A missing profile/role must not hide the memory itself; scenes and atoms
  // can stand without an L3 anchor, they just have no support edge upward.
  const primaryPersona = hasCharacter ? 'l3:character' : hasProfile ? 'l3:profile' : undefined

  // ---- L2: source scenes ----
  interface Scene {
    id: string
    name: string
    text: string
    kind: 'doc' | 'scene'
    owner: string | undefined
    meta: string
  }
  const scenes: Scene[] = []

  if (payload.user.entries.length) {
    scenes.push({
      id: 'l2:user',
      name: t('graph.scene.user'),
      text: payload.user.entries.join('\n'),
      kind: 'scene',
      owner: 'l3:profile',
      meta: t('graph.userMeta', { count: payload.user.entries.length }),
    })
  }
  if (payload.memory.entries.length) {
    scenes.push({
      id: 'l2:session',
      name: t('graph.scene.session'),
      text: payload.memory.entries.join('\n'),
      kind: 'scene',
      owner: primaryPersona,
      meta: t('graph.sessionMeta', { count: payload.memory.entries.length, session: payload.sessionId }),
    })
  }
  for (const doc of payload.knowledge.docs) {
    scenes.push({
      id: `l2:doc:${doc.key}`,
      name: doc.name || doc.key,
      text: doc.content,
      kind: 'doc',
      owner: primaryPersona,
      meta: `${doc.docType || 'doc'} · ${doc.key}`,
    })
  }
  payload.distilled?.scenes.forEach((scene, i) => {
    scenes.push({
      id: `l2:distilled:${i}`,
      name: scene.title,
      text: scene.summary,
      kind: 'scene',
      owner: primaryPersona,
      meta: t('graph.distilledMeta'),
    })
  })
  const factRows: Array<{ text: string; kind: 'fact'; title: string; meta: string }> = []
  for (const fact of payload.knowledge.facts) {
    let kv: Record<string, unknown>
    try {
      kv = JSON.parse(fact.content) as Record<string, unknown>
    } catch {
      kv = { [fact.key]: fact.content }
    }
    for (const [k, v] of Object.entries(kv)) {
      factRows.push({
        text: typeof v === 'string' ? v : JSON.stringify(v),
        kind: 'fact',
        title: k,
        meta: t('graph.factMeta', { key: fact.key }),
      })
    }
  }
  if (payload.knowledge.facts.length) {
    const text = factRows.map(row => `${row.title}: ${row.text}`).join('\n')
    scenes.push({
      id: 'l2:facts',
      name: t('graph.scene.facts'),
      text,
      kind: 'scene',
      owner: primaryPersona,
      meta: t('graph.factsMeta', { groups: payload.knowledge.facts.length }),
    })
  }

  const sceneXs = spread(scenes.length, 130, GRAPH_W - 130)
  scenes.forEach((scene, i) => {
    nodes.push({
      id: scene.id,
      name: scene.name,
      kind: scene.kind,
      layer: 2,
      x: sceneXs[i] ?? GRAPH_W / 2,
      y: 300,
      size: scene.kind === 'doc' ? 22 : 20,
      detail: {
        kind: scene.kind,
        layer: 2,
        title: scene.name,
        text: scene.text,
        meta: `L2 · ${scene.meta}`,
      },
    })
    if (scene.owner) link(scene.id, scene.owner, 3, 'support')
  })

  // A user profile scene also feeds the character's behaviour; keep that
  // cross-link only when both sides exist so the graph is not a strict tree.
  if (hasProfile && hasCharacter) link('l2:user', 'l3:character', 1, 'relate')

  // ---- L1: traceable atoms ----
  const addAtoms = (
    sceneId: string,
    atoms: Array<{ text: string; kind: 'memory' | 'user' | 'fact'; meta?: string; title?: string }>,
    limit = MAX_VISIBLE_ATOMS,
  ): void => {
    const scene = scenes.find(s => s.id === sceneId)
    if (!scene) return
    const parent = nodes.find(n => n.id === sceneId)
    if (!parent) return
    parent.atomTotal = atoms.length
    const visible = atoms.slice(0, limit)
    const hidden = atoms.slice(limit)
    visible.forEach((atom, i) => {
      const x = Math.min(
        GRAPH_W - 40,
        Math.max(40, parent.x + (i - (visible.length - 1) / 2) * 34),
      )
      const y = 500 + (i % 2) * 40
      const id = `l1:${sceneId}:${i}`
      nodes.push({
        id,
        name: truncate(atom.title ?? atom.text, 14),
        kind: atom.kind,
        layer: 1,
        x,
        y,
        size: 7,
        detail: {
          kind: atom.kind,
          layer: 1,
          title: atom.title ?? atom.text,
          text: atom.text,
          meta: atom.meta ?? `L1 · ${scene.name}`,
        },
      })
      link(id, sceneId, 1, 'member')
    })
    if (hidden.length) {
      const x = Math.min(
        GRAPH_W - 40,
        Math.max(40, parent.x + ((visible.length - 1) / 2) * 34 + 52),
      )
      const id = `l1:${sceneId}:more`
      nodes.push({
        id,
        name: `+${hidden.length}`,
        kind: 'more',
        layer: 1,
        x,
        y: 540,
        size: 10,
        detail: {
          kind: 'more',
          layer: 1,
          title: t('graph.moreTitle', { count: hidden.length, name: scene.name }),
          text: hidden.map(a => `- ${a.text}`).join('\n'),
          meta: `L1 · ${scene.name}`,
        },
      })
      link(id, sceneId, 1, 'member')
    }
  }

  addAtoms('l2:user', payload.user.entries.map(text => ({ text, kind: 'user' as const })))
  addAtoms('l2:session', payload.memory.entries.map(text => ({ text, kind: 'memory' as const })))
  if (factRows.length) addAtoms('l2:facts', factRows, 12)

  // Scene-to-scene relatedness: shared tokens are a real, inspectable signal.
  // Capped so the hierarchy stays dominant and the relation layer stays thin.
  const sceneTokens = scenes.map(s => ({ id: s.id, tokens: tokenize(`${s.name} ${s.text}`) }))
  const relations: Array<{ a: string; b: string; weight: number }> = []
  for (let i = 0; i < sceneTokens.length; i++) {
    for (let j = i + 1; j < sceneTokens.length; j++) {
      let shared = 0
      for (const t of sceneTokens[i].tokens) if (sceneTokens[j].tokens.has(t)) shared++
      if (shared >= 2) relations.push({ a: sceneTokens[i].id, b: sceneTokens[j].id, weight: shared })
    }
  }
  relations.sort((a, b) => b.weight - a.weight).slice(0, 8).forEach((r) => {
    link(r.a, r.b, r.weight, 'relate')
  })

  return {
    nodes,
    links,
    layers: {
      atoms: payload.user.entries.length + payload.memory.entries.length + factRows.length,
      scenes: scenes.length,
      personas: l3.length,
    },
    sceneIds: scenes.map(s => s.id),
  }
}
