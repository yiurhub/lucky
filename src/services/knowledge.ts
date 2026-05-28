import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import { join } from "path";
import { getLuckyDir, DEFAULT_KNOWLEDGE } from "../config/index.js";

const KNOWLEDGE_DIR = join(getLuckyDir(), "knowledge");

interface DocumentEntry {
  id: string;
  name: string;
  uri: string;
  docType: string;
  content: string;
  filePath: string;
  importedAt: number;
}

function catalogPath(charId: string): string {
  return join(KNOWLEDGE_DIR, charId, "documents.json");
}

function loadCatalog(charId: string): DocumentEntry[] {
  try {
    const p = catalogPath(charId);
    if (existsSync(p)) return JSON.parse(readFileSync(p, "utf-8"));
  } catch { /* ignore */ }
  return [];
}

function saveCatalog(charId: string, docs: DocumentEntry[]): void {
  const dir = join(KNOWLEDGE_DIR, charId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(catalogPath(charId), JSON.stringify(docs, null, 2));
}

export async function initKnowledge(): Promise<void> {
  if (!existsSync(KNOWLEDGE_DIR)) mkdirSync(KNOWLEDGE_DIR, { recursive: true });
  ensureDefaultKnowledge();
}

function ensureDefaultKnowledge(): void {
  // Seed default knowledge for each default character
  const luckyDir = join(KNOWLEDGE_DIR, "lucky");
  if (!existsSync(luckyDir)) mkdirSync(luckyDir, { recursive: true });

  if (loadCatalog("lucky").length > 0) return;

  const catalog: DocumentEntry[] = DEFAULT_KNOWLEDGE.map(entry => ({
    id: entry.name,
    name: entry.name,
    uri: `knowledge://lucky/${entry.name}`,
    docType: "txt",
    content: entry.content,
    filePath: `lucky/${entry.name}`,
    importedAt: Date.now(),
  }));
  saveCatalog("lucky", catalog);
}

export async function searchKnowledge(query: string, charId = "lucky"): Promise<DocumentEntry[]> {
  const docs = loadCatalog(charId);
  const q = query.toLowerCase();
  return docs.filter(d => d.content.toLowerCase().includes(q) || d.name.toLowerCase().includes(q));
}

export function listKnowledgeBases(): string[] {
  try {
    return readdirSync(KNOWLEDGE_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name);
  } catch { return []; }
}

export async function addKnowledge(charId: string, name: string, content: string): Promise<DocumentEntry> {
  const catalog = loadCatalog(charId);
  const doc: DocumentEntry = {
    id: `${charId}-${name}`,
    name,
    uri: `knowledge://${charId}/${name}`,
    docType: "txt",
    content,
    filePath: `${charId}/${name}`,
    importedAt: Date.now(),
  };
  catalog.push(doc);
  saveCatalog(charId, catalog);
  return doc;
}

export async function getKnowledgeStats(): Promise<{ characters: string[]; documents: number }> {
  const chars = listKnowledgeBases();
  let docs = 0;
  for (const c of chars) docs += loadCatalog(c).length;
  return { characters: chars, documents: docs };
}
