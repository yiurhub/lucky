import { MemorySaver } from "@langchain/langgraph";
import type { RunnableConfig } from "@langchain/core/runnables";
import { Database } from "bun:sqlite";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import { getLuckyDir } from "@/config/index.js";

const SESSIONS_DIR = join(getLuckyDir(), "sessions");

function dbPath(threadId: string) { return join(SESSIONS_DIR, threadId, "checkpoints.db"); }

function openDb(threadId: string): Database {
  const dir = join(SESSIONS_DIR, threadId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const db = new Database(dbPath(threadId), { create: true });
  db.run("PRAGMA journal_mode=WAL");
  db.run("PRAGMA busy_timeout=5000");
  db.run(`CREATE TABLE IF NOT EXISTS checkpoints (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    parent_checkpoint_id TEXT,
    checkpoint TEXT NOT NULL,
    metadata TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
  )`);
  return db;
}

/** Per-session SQLite persistence. Pure storage, no MemorySaver. */
class SessionStore {
  private db: Database;

  constructor(readonly threadId: string) {
    this.db = openDb(threadId);
  }

  put(config: RunnableConfig, checkpoint: any, metadata: any): void {
    const { thread_id = this.threadId, checkpoint_ns = "" } = config.configurable ?? {};
    const cp = checkpoint.checkpoint ?? checkpoint;
    const cid = cp.id ?? cp.checkpoint_id ?? crypto.randomUUID();
    const parent = cp.parent_checkpoint_id ?? null;
    this.db.query(
      `INSERT OR REPLACE INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, unixepoch()*1000)`,
    ).run(thread_id, checkpoint_ns, cid, parent, JSON.stringify(checkpoint), JSON.stringify(metadata));
  }

  getTuple(thread_id: string, checkpoint_ns = "", checkpoint_id?: string): any {
    const row = checkpoint_id
      ? this.db.query("SELECT * FROM checkpoints WHERE thread_id=? AND checkpoint_ns=? AND checkpoint_id=? ORDER BY created_at DESC LIMIT 1").get(thread_id, checkpoint_ns, checkpoint_id)
      : this.db.query("SELECT * FROM checkpoints WHERE thread_id=? AND checkpoint_ns=? ORDER BY created_at DESC LIMIT 1").get(thread_id, checkpoint_ns);
    if (!row) return undefined;
    const r = row as { checkpoint: string; metadata: string; checkpoint_id: string; parent_checkpoint_id: string | null };
    return { checkpoint: JSON.parse(r.checkpoint), metadata: JSON.parse(r.metadata) };
  }

  deleteAll(): void {
    this.db.query("DELETE FROM checkpoints WHERE thread_id=?").run(this.threadId);
  }
}

/**
 * SqliteSaver — extends MemorySaver (hot cache) + SQLite (cold storage).
 * One instance, compiled into the graph. Routes to per-session SQLite DBs.
 */
export class SqliteSaver extends MemorySaver {
  private stores = new Map<string, SessionStore>();

  private store(config: RunnableConfig): SessionStore {
    const tid = (config.configurable?.thread_id as string) || "default";
    let s = this.stores.get(tid);
    if (!s) { s = new SessionStore(tid); this.stores.set(tid, s); }
    return s;
  }

  async put(config: RunnableConfig, checkpoint: any, metadata: any): Promise<RunnableConfig> {
    this.store(config).put(config, checkpoint, metadata);
    return super.put(config, checkpoint, metadata);
  }

  async getTuple(config: RunnableConfig): Promise<any> {
    let mem = await super.getTuple(config);
    if (mem) return mem;

    const tid = (config.configurable?.thread_id as string) || "";
    if (!tid) return undefined;

    const stored = this.store(config).getTuple(tid, (config.configurable?.checkpoint_ns as string) || "", config.configurable?.checkpoint_id as string | undefined);
    if (!stored) return undefined;

    // Hydrate into MemorySaver
    await super.put(config, stored.checkpoint, stored.metadata);
    return super.getTuple(config);
  }

  async deleteThread(threadId: string): Promise<void> {
    await super.deleteThread(threadId);
    this.stores.get(threadId)?.deleteAll();
    this.stores.delete(threadId);
  }

  get stats() {
    return { sessions: this.stores.size };
  }
}

let _instance: SqliteSaver | null = null;

export function createCheckpointer(): SqliteSaver {
  if (!_instance) _instance = new SqliteSaver();
  return _instance;
}

export function getCheckpointer(): SqliteSaver {
  return _instance ?? createCheckpointer();
}
