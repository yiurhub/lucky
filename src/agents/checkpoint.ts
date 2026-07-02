import { MemorySaver } from "@langchain/langgraph";
import type { RunnableConfig } from "@langchain/core/runnables";
import Database from "better-sqlite3";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import { getLuckyDir } from "@/config/index.js";

const SESSIONS_DIR = join(getLuckyDir(), "sessions");

function dbPath(threadId: string) { return join(SESSIONS_DIR, threadId, "checkpoints.db"); }

function openDb(threadId: string): Database.Database {
  const dir = join(SESSIONS_DIR, threadId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const db = new Database(dbPath(threadId));
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(`CREATE TABLE IF NOT EXISTS checkpoints (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    parent_checkpoint_id TEXT,
    checkpoint TEXT NOT NULL,
    metadata TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS writes (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    channel TEXT NOT NULL,
    value TEXT,
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
  )`);
  return db;
}

class SessionStore {
  private db: Database.Database;

  constructor(readonly threadId: string) {
    this.db = openDb(threadId);
  }

  put(checkpoint: any, metadata: any, config?: RunnableConfig): void {
    const { thread_id = this.threadId, checkpoint_ns = "" } = config?.configurable ?? {};
    const cp = checkpoint.checkpoint ?? checkpoint;
    const cid = cp.id ?? cp.checkpoint_id ?? crypto.randomUUID();
    const parent = cp.parent_checkpoint_id ?? null;
    this.db.prepare(
      `INSERT OR REPLACE INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, unixepoch()*1000)`,
    ).run(thread_id, checkpoint_ns, cid, parent, JSON.stringify(checkpoint), JSON.stringify(metadata));
  }

  putWrites(writes: Array<[string, unknown]>, taskId: string, config?: RunnableConfig): void {
    const { thread_id = this.threadId, checkpoint_ns = "" } = config?.configurable ?? {};
    const cid = config?.configurable?.checkpoint_id ?? "pending";
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let idx = 0; idx < writes.length; idx++) {
      const [channel, value] = writes[idx];
      stmt.run(thread_id, checkpoint_ns, cid, taskId, idx, channel, JSON.stringify(value));
    }
  }

  getTuple(thread_id: string, checkpoint_ns = "", checkpoint_id?: string): any {
    const row = checkpoint_id
      ? this.db.prepare("SELECT * FROM checkpoints WHERE thread_id=? AND checkpoint_ns=? AND checkpoint_id=? ORDER BY created_at DESC LIMIT 1").get(thread_id, checkpoint_ns, checkpoint_id)
      : this.db.prepare("SELECT * FROM checkpoints WHERE thread_id=? AND checkpoint_ns=? ORDER BY created_at DESC LIMIT 1").get(thread_id, checkpoint_ns);
    if (!row) return undefined;
    const r = row as { checkpoint: string; metadata: string };
    try {
      return { checkpoint: JSON.parse(r.checkpoint), metadata: JSON.parse(r.metadata) };
    } catch {
      return undefined;
    }
  }

  /** Newest-first list of checkpoints for `SqliteSaver.list` override.
   *  Honours `before` (a checkpoint_id cursor), `limit`, and a shallow
   *  metadata-key `filter` — the only options MemorySaver.list uses. */
  list(thread_id: string, checkpoint_ns: string, before_id: string | undefined, limit: number | undefined, filter: Record<string, unknown> | undefined): Array<{ checkpoint: any; metadata: any; config: RunnableConfig }> {
    const params: unknown[] = [thread_id, checkpoint_ns];
    let where = "WHERE thread_id=? AND checkpoint_ns=?";
    if (before_id) { where += " AND checkpoint_id<?"; params.push(before_id); }
    let sql = `SELECT checkpoint, metadata FROM checkpoints ${where} ORDER BY checkpoint_id DESC`;
    if (limit !== undefined) { sql += " LIMIT ?"; params.push(limit); }
    const rows = this.db.prepare(sql).all(...params) as Array<{ checkpoint: string; metadata: string }>;
    const out: Array<{ checkpoint: any; metadata: any; config: RunnableConfig }> = [];
    for (const r of rows) {
      let cp: any, md: any;
      try { cp = JSON.parse(r.checkpoint); md = JSON.parse(r.metadata); } catch { continue; }
      if (filter && !Object.entries(filter).every(([k, v]) => md[k] === v)) continue;
      out.push({
        checkpoint: cp,
        metadata: md,
        config: { configurable: { thread_id, checkpoint_ns, checkpoint_id: cp.id } },
      });
    }
    return out;
  }

  deleteThread(): void {
    this.db.prepare("DELETE FROM checkpoints WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM writes WHERE thread_id=?").run(this.threadId);
  }

  close(): void {
    this.db.close();
  }
}

/**
 * SqliteSaver — extends MemorySaver (hot cache) + SQLite (cold storage).
 * MemorySaver handles the in-memory hot path; SQLite provides cold-storage fallback
 * on process restart. Writes are mirrored to SQLite for durability.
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
    this.store(config).put(checkpoint, metadata, config);
    return super.put(config, checkpoint, metadata);
  }

  async putWrites(config: RunnableConfig, writes: Array<[string, unknown]>, taskId: string): Promise<void> {
    try { this.store(config).putWrites(writes, taskId, config); } catch {}
    return super.putWrites(config, writes, taskId);
  }

  async getTuple(config: RunnableConfig): Promise<any> {
    const mem = await super.getTuple(config);
    if (mem) return mem;

    const tid = (config.configurable?.thread_id as string) || "";
    if (!tid) return undefined;

    const stored = this.store(config).getTuple(
      tid,
      (config.configurable?.checkpoint_ns as string) || "",
      config.configurable?.checkpoint_id as string | undefined,
    );
    if (!stored) return undefined;

    // Hydrate into MemorySaver for subsequent hot-cache hits
    await super.put(config, stored.checkpoint, stored.metadata);
    return super.getTuple(config);
  }

  /** Override MemorySaver.list so `getStateHistory` walks SQLite instead
   *  of only the in-process map. Without this, after a restart the
   *  saver "forgets" every checkpoint written by previous processes —
   *  lifetime counters and per-day buckets silently collapse to the
   *  most recent turn. Walks SQLite newest-first to match the
   *  MemorySaver ordering. */
  async *list(config: RunnableConfig, options?: { before?: RunnableConfig; limit?: number; filter?: Record<string, unknown> }): AsyncGenerator<any> {
    const tid = (config.configurable?.thread_id as string) || "";
    if (!tid) return;
    const ns = (config.configurable?.checkpoint_ns as string) || "";
    const beforeId = options?.before?.configurable?.checkpoint_id as string | undefined;
    const limit = options?.limit;
    const filter = options?.filter;
    const rows = this.store(config).list(tid, ns, beforeId, limit, filter);
    for (const row of rows) yield row;
  }

  async deleteThread(threadId: string): Promise<void> {
    await super.deleteThread(threadId);
    const s = this.stores.get(threadId);
    if (s) {
      s.deleteThread();
      s.close();
      this.stores.delete(threadId);
    }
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
