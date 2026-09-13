// Graph derivation for the memory panel — turns the /api/v1/memory/graph
// raw payload into nodes + links. Edges are derived client-side: keyword
// co-occurrence between content nodes (English words + Chinese 2-grams,
// ≥1 shared token), entry→target-cluster hubs, and persona→knowledge
// ownership (persona id doubles as the knowledge charId).

export interface MemoryTargetSnapshot {
  entries: string[];
  charCount: number;
  charLimit: number;
}

export interface MemoryGraphPayload {
  available: boolean;
  /** The session whose `memory` entries this payload carries — the agent's
   *  own notes are per session; `user` and knowledge are shared. */
  sessionId?: string;
  memory: MemoryTargetSnapshot;
  user: MemoryTargetSnapshot;
  knowledge: {
    facts: Array<{ key: string; content: string }>;
    docs: Array<{ key: string; id: string; name: string; docType: string; content: string }>;
  };
  personas: Array<{ id: string; name: string; character?: string; traits?: string[]; backstory?: string }>;
}

export type NodeKind = 'hub' | 'memory' | 'user' | 'doc' | 'fact' | 'persona';

/** What the detail sidebar renders for a selected node. */
export interface GraphNodeDetail {
  kind: NodeKind;
  title: string;
  text: string;
  meta?: string;
  charCount?: number;
  charLimit?: number;
  /** Persona cards only — rendered as chips above the body text. */
  traits?: string[];
}

export interface GraphNode {
  id: string;
  /** Short graph label (sidebar carries the full title). */
  name: string;
  kind: NodeKind;
  size: number;
  /** Edge count — drives the always-on label tier (high-degree nodes keep
   *  their label while leaf labels are hover-only). */
  degree: number;
  detail: GraphNodeDetail;
}

export interface GraphLink {
  source: string;
  target: string;
  weight: number;
}

export interface MemoryGraph {
  nodes: GraphNode[];
  links: GraphLink[];
}

/** Compose a persona node's preview text from the parsed persona.json card
 *  (character + backstory) — traits ride the detail's own field as chips. */
function personaText(p: MemoryGraphPayload['personas'][number]): string {
  const parts: string[] = [];
  if (p.character) parts.push(p.character);
  if (p.backstory) parts.push(p.backstory);
  return parts.join('\n\n');
}

export const KIND_LABEL: Record<NodeKind, string> = {
  hub: '簇',
  memory: '记忆条目',
  user: '用户画像',
  doc: '知识文档',
  fact: '知识要点',
  persona: '角色',
};

/** Connective English tokens too common to link on. */
const STOP = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'are',
  'was',
  'you',
  'your',
  'our',
  'their',
  'its',
  'not',
  'but',
  'has',
  'have',
  'had',
  'will',
  'can',
  'all',
  'use',
  'used',
  'using',
  'when',
  'what',
  'which',
  'into',
  'onto',
  'per',
  'via',
  'any',
  'each',
  'them',
  'they',
  'than',
  'then',
]);

/** Mixed CJK/Latin tokenizer — Latin/digit word chunks plus Chinese 2-grams
 *  (single CJK chars kept as-is). Paths split on punctuation naturally. */
export function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9_-]*/g)) {
    if (m[0].length >= 2 && !STOP.has(m[0])) out.add(m[0]);
  }
  for (const m of lower.matchAll(/[一-鿿]+/g)) {
    const s = m[0];
    if (s.length === 1) {
      out.add(s);
      continue;
    }
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  }
  return out;
}

const truncate = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Build the node/link model. Deterministic; safe on an all-empty payload. */
export function buildGraph(payload: MemoryGraphPayload): MemoryGraph {
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const seenNodes = new Set<string>();
  const seenLinks = new Set<string>();
  const node = (n: Omit<GraphNode, 'degree'>): void => {
    if (seenNodes.has(n.id)) return;
    seenNodes.add(n.id);
    nodes.push({ ...n, degree: 0 });
  };
  const link = (source: string, target: string, weight: number): void => {
    if (source === target || !seenNodes.has(source) || !seenNodes.has(target)) return;
    const key = source < target ? `${source} ${target}` : `${target} ${source}`;
    if (seenLinks.has(key)) return;
    seenLinks.add(key);
    links.push({ source, target, weight });
  };

  // Target-cluster hubs group the layout; a hub exists only when fed. Its
  // preview carries the same derived counts the KPI strip shows, so selecting
  // a cluster says what it holds instead of leaving the panel blank.
  const hubs: Array<{ id: string; label: string; summary: string; has: boolean }> = [
    {
      id: 'hub:memory',
      label: '记忆 MEMORY',
      summary: `${payload.memory.entries.length} 条记忆条目`,
      has: payload.memory.entries.length > 0,
    },
    {
      id: 'hub:user',
      label: '画像 USER',
      summary: `${payload.user.entries.length} 条用户画像`,
      has: payload.user.entries.length > 0,
    },
    {
      id: 'hub:knowledge',
      label: '知识 KNOWLEDGE',
      summary: `${payload.knowledge.docs.length} 篇知识文档 · ${payload.knowledge.facts.length} 组知识要点`,
      has: payload.knowledge.docs.length + payload.knowledge.facts.length > 0,
    },
  ];
  for (const h of hubs) {
    if (!h.has) continue;
    node({ id: h.id, name: h.label, kind: 'hub', size: 30, detail: { kind: 'hub', title: h.label, text: h.summary } });
  }

  // Content nodes — entries / docs / fact keys all join the co-occurrence pass.
  const contentNodes: Array<{ id: string; tokens: Set<string> }> = [];

  const addEntries = (t: MemoryTargetSnapshot, kind: 'memory' | 'user', hubId: string): void => {
    t.entries.forEach((text, i) => {
      const id = `${kind}:${i}`;
      node({
        id,
        name: truncate(text, 22),
        kind,
        size: 13,
        detail: {
          kind,
          title: truncate(text, 48),
          text,
          meta: `条目 ${i + 1}`,
          charCount: t.charCount,
          charLimit: t.charLimit,
        },
      });
      link(id, hubId, 2);
      contentNodes.push({ id, tokens: tokenize(text) });
    });
  };
  addEntries(payload.memory, 'memory', 'hub:memory');
  addEntries(payload.user, 'user', 'hub:user');

  for (const doc of payload.knowledge.docs) {
    const id = `doc:${doc.key}`;
    node({
      id,
      name: truncate(doc.name || doc.key, 24),
      kind: 'doc',
      size: 17,
      detail: {
        kind: 'doc',
        title: doc.name || doc.key,
        text: doc.content,
        meta: `${doc.docType || 'doc'} · ${doc.key}`,
      },
    });
    link(id, 'hub:knowledge', 2);
    contentNodes.push({ id, tokens: tokenize(`${doc.name} ${doc.content}`) });
  }

  // Facts content is JSON ({key: value}); unparsable content stays one node.
  for (const fact of payload.knowledge.facts) {
    const charId = fact.key;
    let kv: Record<string, unknown>;
    try {
      kv = JSON.parse(fact.content) as Record<string, unknown>;
    } catch {
      kv = { [charId]: fact.content };
    }
    for (const [k, v] of Object.entries(kv)) {
      const text = typeof v === 'string' ? v : JSON.stringify(v);
      const id = `fact:${charId}:${k}`;
      node({
        id,
        name: truncate(k, 20),
        kind: 'fact',
        size: 15,
        detail: { kind: 'fact', title: k, text, meta: `charId ${charId}` },
      });
      link(id, 'hub:knowledge', 1);
      contentNodes.push({ id, tokens: tokenize(`${k} ${text}`) });
    }
  }

  // Personas anchor their knowledge (persona id == knowledge charId) —
  // direct edges to each owned fact/doc node.
  for (const p of payload.personas) {
    const id = `per:${p.id}`;
    node({
      id,
      name: p.name,
      kind: 'persona',
      size: 22,
      detail: { kind: 'persona', title: p.name, text: personaText(p), meta: `id ${p.id}`, traits: p.traits },
    });
    for (const n of nodes) {
      if (n.id.startsWith(`fact:${p.id}:`)) link(id, n.id, 1);
      else if (n.id.startsWith(`doc:${p.id}/`)) link(id, n.id, 2);
    }
  }

  // Keyword co-occurrence — ≥1 shared token links two content nodes; the
  // shared count becomes the link weight. Built through a token→node
  // inverted index instead of all-pairs intersection: each token's bucket
  // votes for every node pair carrying it, so cost tracks actual overlap,
  // not n².
  const byToken = new Map<string, number[]>();
  contentNodes.forEach((cn, i) => {
    for (const t of cn.tokens) {
      const bucket = byToken.get(t);
      if (bucket) bucket.push(i);
      else byToken.set(t, [i]);
    }
  });
  const pairWeight = new Map<string, number>();
  for (const bucket of byToken.values()) {
    for (let a = 0; a < bucket.length; a++) {
      for (let b = a + 1; b < bucket.length; b++) {
        const ida = contentNodes[bucket[a]].id;
        const idb = contentNodes[bucket[b]].id;
        const key = ida < idb ? `${ida} ${idb}` : `${idb} ${ida}`;
        pairWeight.set(key, (pairWeight.get(key) ?? 0) + 1);
      }
    }
  }
  for (const [key, weight] of pairWeight) {
    const split = key.indexOf(' ');
    link(key.slice(0, split), key.slice(split + 1), weight);
  }

  // Degree feeds the label tier + the co-occurrence weight tiers.
  const degree = new Map<string, number>();
  for (const l of links) {
    degree.set(l.source, (degree.get(l.source) ?? 0) + 1);
    degree.set(l.target, (degree.get(l.target) ?? 0) + 1);
  }
  for (const n of nodes) n.degree = degree.get(n.id) ?? 0;

  return { nodes, links };
}
