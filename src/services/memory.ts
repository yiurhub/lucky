import { homedir } from "os";
import { join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { LocalDocumentIndex, LocalEmbeddings } from "vectra";

const MEMORIES_DIR = join(homedir(), ".lucky", "memories");
const VECTOR_STORE_DIR = join(MEMORIES_DIR, "vector_store");
const MEMORIES_JSON_PATH = join(MEMORIES_DIR, "memories.json");

interface MemoryEntry {
  id: string;
  content: string;
  userId: string;
  timestamp: number;
}

interface MemorySearchResult {
  id: string;
  content: string;
  userId: string;
  timestamp: number;
  score?: number;
}

let vectorIndex: LocalDocumentIndex | null = null;
let embeddingsAvailable = true;

export async function initMemory(): Promise<void> {
  if (!existsSync(MEMORIES_DIR)) {
    mkdirSync(MEMORIES_DIR, { recursive: true });
  }
  if (!existsSync(VECTOR_STORE_DIR)) {
    mkdirSync(VECTOR_STORE_DIR, { recursive: true });
  }

  try {
    const embeddings = new LocalEmbeddings();
    vectorIndex = new LocalDocumentIndex({
      folderPath: VECTOR_STORE_DIR,
      indexName: "memories-index",
      embeddings,
    });
    if (!(await vectorIndex.isCatalogCreated())) {
      await vectorIndex.createIndex({ version: 1 });
    }
  } catch {
    embeddingsAvailable = false;
    console.warn("Vector embeddings unavailable, using keyword search fallback");
  }
}

function loadMemories(): MemoryEntry[] {
  if (!existsSync(MEMORIES_JSON_PATH)) return [];
  try { return JSON.parse(readFileSync(MEMORIES_JSON_PATH, "utf-8")); }
  catch { return []; }
}

function saveMemories(memories: MemoryEntry[]): void {
  writeFileSync(MEMORIES_JSON_PATH, JSON.stringify(memories, null, 2));
}

export async function addMemory(content: string, userId: string = "default"): Promise<string> {
  await initMemory();

  const id = crypto.randomUUID();
  const timestamp = Date.now();

  if (vectorIndex && embeddingsAvailable) {
    try {
      await vectorIndex.upsertDocument(
        `memory:${id}`, content, "memory",
        { memoryId: id, userId, timestamp } as any
      );
    } catch { /* fallback */ }
  }

  const memories = loadMemories();
  memories.push({ id, content, userId, timestamp });
  saveMemories(memories);

  return id;
}

export async function searchMemory(query: string, limit: number = 5): Promise<MemorySearchResult[]> {
  await initMemory();

  if (vectorIndex && embeddingsAvailable) {
    try {
      const results = await vectorIndex.queryDocuments(query, { maxDocuments: limit, maxChunks: 1 });
      const out: MemorySearchResult[] = [];
      for (const r of results) {
        const text = await r.loadText();
        const meta = await r.loadMetadata() as any;
        out.push({
          id: r.uri.replace("memory:", ""),
          content: text,
          userId: meta?.userId || "default",
          timestamp: meta?.timestamp || 0,
          score: r.score,
        });
      }
      if (out.length > 0) return out;
    } catch { /* fall through */ }
  }

  // Keyword fallback
  const memories = loadMemories();
  const ql = query.toLowerCase();
  return memories
    .map(m => ({ ...m, score: m.content.toLowerCase().includes(ql) ? m.content.toLowerCase().split(ql).length - 1 : 0 }))
    .filter(m => m.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score, ...m }) => ({ ...m, score }));
}

export async function listMemories(limit: number = 100): Promise<MemoryEntry[]> {
  return loadMemories().slice(-limit);
}

export async function deleteMemory(memoryId: string): Promise<void> {
  await initMemory();
  if (vectorIndex) {
    try { await vectorIndex.deleteDocument(`memory:${memoryId}`); } catch { /* ignore */ }
  }
  saveMemories(loadMemories().filter(m => m.id !== memoryId));
}

export async function getMemoryHistory(memoryId?: string, limit: number = 50): Promise<MemoryEntry[]> {
  const all = loadMemories();
  if (memoryId) return all.filter(m => m.id === memoryId).slice(-limit);
  return all.slice(-limit);
}
