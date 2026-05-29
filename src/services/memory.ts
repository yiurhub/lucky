/**
 * Long-term memory persistence.
 *   Vectra — local vector index for semantic search
 *   better-sqlite3 — memory history database
 *   @huggingface/transformers — local embeddings
 * (This is Mem0's internal architecture, mem0ai TS SDK has no OSS mode.)
 */
import { getLuckyDir } from "@/config/index.js";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import { LocalDocumentIndex, LocalEmbeddings } from "vectra";
import Database from "better-sqlite3";

export const MEMORY_DIR = join(getLuckyDir(), "workspaces", "memory");
export const VECTOR_DIR = join(MEMORY_DIR, "vector_store");
export const DB_PATH = join(MEMORY_DIR, "history.db");

let vectorIndex: LocalDocumentIndex | null = null;
let db: Database.Database | null = null;
let mem0Initialized = false;

export async function initMemory(): Promise<void> {
  if (mem0Initialized) return;
  if (!existsSync(MEMORY_DIR)) mkdirSync(MEMORY_DIR, { recursive: true });

  // better-sqlite3 for memory history (Mem0's history.db)
  db = new Database(DB_PATH);
  db.exec(`CREATE TABLE IF NOT EXISTS memory_history (
    id TEXT PRIMARY KEY, content TEXT NOT NULL, user_id TEXT DEFAULT 'default',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`);

  // Vectra for semantic vector search (Mem0's vector store)
  try {
    vectorIndex = new LocalDocumentIndex({ folderPath: VECTOR_DIR, indexName: "memory", embeddings: new LocalEmbeddings() });
    if (!(await vectorIndex.isCatalogCreated())) await vectorIndex.createIndex({ version: 1 });
  } catch { /* embeddings unavailable */ }

  mem0Initialized = true;
}

export async function addMemory(content: string, userId: string = "default"): Promise<string> {
  await initMemory();
  const id = crypto.randomUUID();
  const now = Date.now();

  if (vectorIndex) {
    try { await vectorIndex.upsertDocument(`memory:${id}`, content, "memory", { userId, timestamp: now } as any); } catch {}
  }
  db!.prepare("INSERT INTO memory_history (id, content, user_id, created_at, updated_at) VALUES (?,?,?,?,?)").run(id, content, userId, now, now);

  return id;
}

export async function searchMemory(query: string, limit: number = 5): Promise<Array<{ id: string; content: string; timestamp: number; score?: number }>> {
  await initMemory();

  if (vectorIndex) {
    try {
      const results = await vectorIndex.queryDocuments(query, { maxDocuments: limit, maxChunks: 1 });
      if (results.length > 0) {
        const out = [];
        for (const r of results) {
          const text = await r.loadText();
          const meta = await r.loadMetadata() as any;
          out.push({ id: r.uri.replace("memory:", ""), content: text, timestamp: meta?.timestamp || 0, score: r.score });
        }
        return out;
      }
    } catch { /* fall through */ }
  }

  // SQLite keyword fallback
  const rows = db!.prepare("SELECT id, content, created_at as timestamp FROM memory_history WHERE content LIKE ? ORDER BY created_at DESC LIMIT ?").all(`%${query}%`, limit) as any[];
  return rows.map((r: any) => ({ id: r.id, content: r.content, timestamp: r.timestamp }));
}

export async function listMemory(limit: number = 100): Promise<any[]> {
  await initMemory();
  return db!.prepare("SELECT * FROM memory_history ORDER BY created_at DESC LIMIT ?").all(limit) as any[];
}

export async function deleteMemory(id: string): Promise<void> {
  await initMemory();
  if (vectorIndex) { try { await vectorIndex.deleteDocument(`memory:${id}`); } catch {} }
  db!.prepare("DELETE FROM memory_history WHERE id = ?").run(id);
}
