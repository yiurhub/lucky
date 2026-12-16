import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { DEFAULT_WORLDVIEW_MD, DEFAULT_DIALOGUES_JSONL, DEFAULT_FACTS } from './default-knowledge.js'
import { getLuckyDir } from '@lucky/home-paths'

const KNOWLEDGE_DIR = join(getLuckyDir(), 'knowledge')

interface DocumentEntry {
  id: string
  name: string
  uri: string
  docType: string
  filePath: string
  importedAt: number
}

/** A character id must be one path segment — ids reach here from routes and
 *  from the persona store, and the catalog path is joined under KNOWLEDGE_DIR. */
function isSafeSegment(id: string): boolean {
  if (!id || id === '.' || id === '..') return false
  if (/[\\/:\x00-\x1f]/.test(id)) return false
  return id === id.trim() && !id.endsWith('.')
}

function catalogPath(charId: string): string {
  if (!isSafeSegment(charId)) throw new Error(`invalid knowledge char id "${charId}"`)
  return join(KNOWLEDGE_DIR, charId, 'catalog.json')
}

async function loadCatalog(charId: string): Promise<DocumentEntry[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(catalogPath(charId), 'utf-8'))
    // The catalog is user-editable on disk; a row with no file path is not a
    // readable doc and must not take the whole graph down.
    return Array.isArray(parsed)
      ? parsed.filter((d): d is DocumentEntry =>
        typeof d === 'object' && d !== null && typeof (d as DocumentEntry).filePath === 'string')
      : []
  } catch {
    return []
  }
}

async function saveCatalog(charId: string, docs: DocumentEntry[]): Promise<void> {
  const file = catalogPath(charId)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(docs, null, 2))
}

/** A catalog `filePath` is user-editable JSON — it must stay under KNOWLEDGE_DIR. */
async function readDocContent(filePath: string): Promise<string> {
  const root = resolve(KNOWLEDGE_DIR)
  const target = resolve(root, filePath)
  if (!target.startsWith(`${root}${sep}`)) return ''
  try {
    return await readFile(target, 'utf-8')
  } catch {
    return ''
  }
}

export interface KnowledgeDoc {
  key: string
  id: string
  name: string
  docType: string
  content: string
}

/** One character's base as the read side sees it: the facts doc (the only one
 *  that reaches the system prompt) plus every cataloged doc with its content. */
export interface KnowledgeGraph {
  facts: Array<{ key: string; content: string }>
  docs: KnowledgeDoc[]
}

/** Structured read of one character's base. */
export async function knowledgeGraph(charId = 'lucky'): Promise<KnowledgeGraph> {
  const facts: Array<{ key: string; content: string }> = []
  const docs: KnowledgeDoc[] = []
  for (const d of await loadCatalog(charId)) {
    const content = await readDocContent(d.filePath)
    if (d.filePath.endsWith('facts.json')) facts.push({ key: charId, content })
    else docs.push({ key: `${charId}/${d.name}`, id: d.id, name: d.name, docType: d.docType, content })
  }
  return { facts, docs }
}

/** Load concise knowledge for system prompt (facts only, not full docs). */
export async function loadKnowledgeContext(charId = 'lucky'): Promise<string> {
  const { facts, docs } = await knowledgeGraph(charId)
  const content = facts[0]?.content ?? ''
  if (!content) return ''
  // List available docs for on-demand reading. Path uses charId so non-default
  // characters (charId !== "lucky") resolve to the right directory.
  const docNames = docs.map(d => d.name).join(', ')
  const hint = docNames
    ? `\nAvailable knowledge docs (use read tool: ~/.lucky/knowledge/${charId}/<name>): ${docNames}`
    : ''
  return `<knowledge>\n${content}${hint}\n</knowledge>`
}

export async function initKnowledge(): Promise<void> {
  await mkdir(KNOWLEDGE_DIR, { recursive: true })
  await ensureDefaultKnowledge()
}

async function ensureDefaultKnowledge(): Promise<void> {
  const charDir = join(KNOWLEDGE_DIR, 'lucky')
  await mkdir(charDir, { recursive: true })

  // Seed each default doc only when missing on disk — never overwrite a
  // file the user has edited. Catalog entries are added only for files we
  // actually wrote, so the existing `importedAt` of an already-cataloged
  // doc stays put.
  const catalog = await loadCatalog('lucky')
  const now = Date.now()
  let added = 0

  // worldview.md
  const worldviewPath = 'lucky/worldview.md'
  const worldviewFile = join(charDir, 'worldview.md')
  if (!(await pathExists(worldviewFile))) {
    await writeFile(worldviewFile, DEFAULT_WORLDVIEW_MD)
    upsertDoc(catalog, {
      id: 'lucky-worldview',
      name: '世界观设定',
      uri: 'knowledge://lucky/worldview.md',
      docType: 'markdown',
      filePath: worldviewPath,
      importedAt: now,
    })
    added++
  }

  // dialogues.jsonl
  const dialoguesPath = 'lucky/dialogues.jsonl'
  const dialoguesFile = join(charDir, 'dialogues.jsonl')
  if (!(await pathExists(dialoguesFile))) {
    await writeFile(dialoguesFile, DEFAULT_DIALOGUES_JSONL)
    upsertDoc(catalog, {
      id: 'lucky-dialogues',
      name: '对话示例',
      uri: 'knowledge://lucky/dialogues.jsonl',
      docType: 'jsonl',
      filePath: dialoguesPath,
      importedAt: now,
    })
    added++
  }

  // facts.json
  const factsPath = 'lucky/facts.json'
  const factsFile = join(charDir, 'facts.json')
  if (!(await pathExists(factsFile))) {
    await writeFile(factsFile, JSON.stringify(DEFAULT_FACTS, null, 2))
    upsertDoc(catalog, {
      id: 'lucky-facts',
      name: 'facts',
      uri: 'knowledge://lucky/facts.json',
      docType: 'json',
      filePath: factsPath,
      importedAt: now,
    })
    added++
  }

  if (added > 0) await saveCatalog('lucky', catalog)
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await readFile(p)
    return true
  } catch {
    return false
  }
}

function upsertDoc(catalog: DocumentEntry[], doc: DocumentEntry) {
  const idx = catalog.findIndex(d => d.id === doc.id)
  if (idx >= 0) catalog[idx] = doc
  else catalog.push(doc)
}

export { ensureDefaultKnowledge }
