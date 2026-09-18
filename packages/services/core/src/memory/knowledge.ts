import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_WORLDVIEW_MD, DEFAULT_DIALOGUES_JSONL, DEFAULT_FACTS } from './default-knowledge.js';
import { getLuckyDir } from '@lucky/config-core';

const KNOWLEDGE_DIR = join(getLuckyDir(), 'knowledge');

interface DocumentEntry {
  id: string;
  name: string;
  uri: string;
  docType: string;
  filePath: string;
  importedAt: number;
}

function catalogPath(charId: string): string {
  return join(KNOWLEDGE_DIR, charId, 'catalog.json');
}

async function loadCatalog(charId: string): Promise<DocumentEntry[]> {
  try {
    const p = catalogPath(charId);
    return JSON.parse(await readFile(p, 'utf-8'));
  } catch {
    return [];
  }
}

async function saveCatalog(charId: string, docs: DocumentEntry[]): Promise<void> {
  const dir = join(KNOWLEDGE_DIR, charId);
  await mkdir(dir, { recursive: true });
  await writeFile(catalogPath(charId), JSON.stringify(docs, null, 2));
}

async function readDocContent(filePath: string): Promise<string> {
  try {
    return await readFile(join(KNOWLEDGE_DIR, filePath), 'utf-8');
  } catch {
    return '';
  }
}

export interface KnowledgeDoc {
  key: string;
  id: string;
  name: string;
  docType: string;
  content: string;
}

/** One character's base as the read side sees it: the facts doc (the only one
 *  that reaches the system prompt) plus every cataloged doc with its content. */
export interface KnowledgeGraph {
  facts: Array<{ key: string; content: string }>;
  docs: KnowledgeDoc[];
}

/** Structured read of one character's base. */
export async function knowledgeGraph(charId = 'lucky'): Promise<KnowledgeGraph> {
  const facts: Array<{ key: string; content: string }> = [];
  const docs: KnowledgeDoc[] = [];
  for (const d of await loadCatalog(charId)) {
    const content = await readDocContent(d.filePath);
    if (d.filePath.endsWith('facts.json')) facts.push({ key: charId, content });
    else docs.push({ key: `${charId}/${d.name}`, id: d.id, name: d.name, docType: d.docType, content });
  }
  return { facts, docs };
}

/** Load concise knowledge for system prompt (facts only, not full docs). */
export async function loadKnowledgeContext(charId = 'lucky'): Promise<string> {
  const { facts, docs } = await knowledgeGraph(charId);
  const content = facts[0]?.content ?? '';
  if (!content) return '';
  // List available docs for on-demand reading. Path uses charId so non-default
  // characters (charId !== "lucky") resolve to the right directory.
  const docNames = docs.map((d) => d.name).join(', ');
  const hint = docNames
    ? `\nAvailable knowledge docs (use read tool: ~/.lucky/knowledge/${charId}/<name>): ${docNames}`
    : '';
  return `<knowledge>\n${content}${hint}\n</knowledge>`;
}

export async function initKnowledge(): Promise<void> {
  await mkdir(KNOWLEDGE_DIR, { recursive: true });
  await ensureDefaultKnowledge();
}

async function ensureDefaultKnowledge(): Promise<void> {
  const charDir = join(KNOWLEDGE_DIR, 'lucky');
  await mkdir(charDir, { recursive: true });

  // Seed each default doc only when missing on disk — never overwrite a
  // file the user has edited. Catalog entries are added only for files we
  // actually wrote, so the existing `importedAt` of an already-cataloged
  // doc stays put.
  const catalog = await loadCatalog('lucky');
  const now = Date.now();
  let added = 0;

  // worldview.md
  const worldviewPath = 'lucky/worldview.md';
  const worldviewFile = join(charDir, 'worldview.md');
  if (!(await pathExists(worldviewFile))) {
    await writeFile(worldviewFile, DEFAULT_WORLDVIEW_MD);
    upsertDoc(catalog, {
      id: 'lucky-worldview',
      name: '世界观设定',
      uri: 'knowledge://lucky/worldview.md',
      docType: 'markdown',
      filePath: worldviewPath,
      importedAt: now,
    });
    added++;
  }

  // dialogues.jsonl
  const dialoguesPath = 'lucky/dialogues.jsonl';
  const dialoguesFile = join(charDir, 'dialogues.jsonl');
  if (!(await pathExists(dialoguesFile))) {
    await writeFile(dialoguesFile, DEFAULT_DIALOGUES_JSONL);
    upsertDoc(catalog, {
      id: 'lucky-dialogues',
      name: '对话示例',
      uri: 'knowledge://lucky/dialogues.jsonl',
      docType: 'jsonl',
      filePath: dialoguesPath,
      importedAt: now,
    });
    added++;
  }

  // facts.json
  const factsPath = 'lucky/facts.json';
  const factsFile = join(charDir, 'facts.json');
  if (!(await pathExists(factsFile))) {
    await writeFile(factsFile, JSON.stringify(DEFAULT_FACTS, null, 2));
    upsertDoc(catalog, {
      id: 'lucky-facts',
      name: 'facts',
      uri: 'knowledge://lucky/facts.json',
      docType: 'json',
      filePath: factsPath,
      importedAt: now,
    });
    added++;
  }

  if (added > 0) await saveCatalog('lucky', catalog);
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await readFile(p);
    return true;
  } catch {
    return false;
  }
}

function upsertDoc(catalog: DocumentEntry[], doc: DocumentEntry) {
  const idx = catalog.findIndex((d) => d.id === doc.id);
  if (idx >= 0) catalog[idx] = doc;
  else catalog.push(doc);
}

export async function searchKnowledge(
  query: string,
  charId = 'lucky'
): Promise<Array<DocumentEntry & { content: string }>> {
  const docs = await loadCatalog(charId);
  const q = query.toLowerCase();
  const out: Array<DocumentEntry & { content: string }> = [];
  for (const d of docs) {
    const content = await readDocContent(d.filePath);
    if (content.toLowerCase().includes(q) || d.name.toLowerCase().includes(q)) {
      out.push({ ...d, content });
    }
  }
  return out;
}

export async function listKnowledgeBases(): Promise<string[]> {
  try {
    const entries = await readdir(KNOWLEDGE_DIR, { withFileTypes: true });
    return entries.filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

export async function addKnowledge(charId: string, name: string, content: string): Promise<DocumentEntry> {
  const catalog = await loadCatalog(charId);
  const filePath = `${charId}/${name}`;
  await writeFile(join(KNOWLEDGE_DIR, filePath), content);
  const doc: DocumentEntry = {
    id: `${charId}-${name}`,
    name,
    uri: `knowledge://${charId}/${name}`,
    docType: 'txt',
    filePath,
    importedAt: Date.now(),
  };
  catalog.push(doc);
  await saveCatalog(charId, catalog);
  return doc;
}

export async function getKnowledgeStats(): Promise<{ characters: string[]; documents: number }> {
  await initKnowledge();
  const chars = await listKnowledgeBases();
  let docs = 0;
  for (const c of chars) docs += (await loadCatalog(c)).length;
  return { characters: chars, documents: docs };
}

export { ensureDefaultKnowledge };
