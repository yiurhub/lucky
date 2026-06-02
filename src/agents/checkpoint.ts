import { MemorySaver } from "@langchain/langgraph";
import type { RunnableConfig } from "@langchain/core/runnables";
import { Database } from "bun:sqlite";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("checkpoint");
const SESSIONS_DIR = join(getLuckyDir(), "sessions");

function openDb(threadId: string): Database {
  const dir = join(SESSIONS_DIR, threadId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const path = join(dir, "checkpoints.db");
  const db = new Database(path, { create: true });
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

/**
 * Per-session SqliteSaver.  One instance per thread_id.  The router
 * below creates and caches these lazily at invoke time.
 */
class SessionSqliteSaver extends MemorySaver {
  private db: Database;
  threadId: string;

  constructor(threadId: string) {
    super();
    this.threadId = threadId;
    this.db = openDb(threadId);
  }

  async put(config: RunnableConfig, checkpoint: any, metadata: any): Promise<RunnableConfig> {
    const result = await super.put(config, checkpoint, metadata);
    try {
      const { thread_id = this.threadId, checkpoint_ns = "" } = config.configurable ?? {};
      const cp = checkpoint.checkpoint ?? checkpoint;
      const cid = cp.id ?? cp.checkpoint_id ?? crypto.randomUUID();
      const parent = cp.parent_checkpoint_id ?? null;
      this.db.query(
        `INSERT OR REPLACE INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, unixepoch()*1000)`,
      ).run(thread_id, checkpoint_ns, cid, parent, JSON.stringify(checkpoint), JSON.stringify(metadata));
    } catch (e: any) {
      log.warn({ err: e.message, threadId: this.threadId }, "put failed");
    }
    return result;
  }

  async getTuple(config: RunnableConfig): Promise<any> {
    const mem = await super.getTuple(config);
    if (mem) return mem;

    const { thread_id = this.threadId, checkpoint_ns = "", checkpoint_id } = config.configurable ?? {};
    try {
      const row = checkpoint_id
        ? this.db.query("SELECT * FROM checkpoints WHERE thread_id=? AND checkpoint_ns=? AND checkpoint_id=? ORDER BY created_at DESC LIMIT 1").get(thread_id, checkpoint_ns, checkpoint_id)
        : this.db.query("SELECT * FROM checkpoints WHERE thread_id=? AND checkpoint_ns=? ORDER BY created_at DESC LIMIT 1").get(thread_id, checkpoint_ns);
      if (row) {
        const r = row as { checkpoint: string; metadata: string };
        await super.put(config, JSON.parse(r.checkpoint), JSON.parse(r.metadata));
        return super.getTuple(config);
      }
    } catch (e: any) {
      log.warn({ err: e.message, thread_id }, "getTuple failed");
    }
    return undefined;
  }

  async deleteThread(threadId: string): Promise<void> {
    await super.deleteThread(threadId);
    try { this.db.query("DELETE FROM checkpoints WHERE thread_id=?").run(threadId); } catch {}
  }

  get stats() {
    try {
      return { checkpointCount: (this.db.query("SELECT COUNT(*) as c FROM checkpoints").get() as any)?.c ?? 0 };
    } catch { return { checkpointCount: 0 }; }
  }
}

/**
 * Router — a single checkpointer given to compileGraph().
 * Lazily creates and caches per-session SessionSqliteSaver
 * based on config.configurable.thread_id.
 */
export class SqliteSaver extends MemorySaver {
  private sessions = new Map<string, SessionSqliteSaver>();

  private route(config: RunnableConfig): SessionSqliteSaver {
    const tid = (config.configurable?.thread_id as string) || "default";
    let s = this.sessions.get(tid);
    if (!s) {
      s = new SessionSqliteSaver(tid);
      this.sessions.set(tid, s);
    }
    return s;
  }

  async put(config: RunnableConfig, checkpoint: any, metadata: any): Promise<RunnableConfig> {
    const result = await super.put(config, checkpoint, metadata);
    await this.route(config).put(config, checkpoint, metadata);
    return result;
  }

  async getTuple(config: RunnableConfig): Promise<any> {
    const mem = await super.getTuple(config);
    if (mem) return mem;
    return this.route(config).getTuple(config);
  }

  async deleteThread(threadId: string): Promise<void> {
    await super.deleteThread(threadId);
    const s = this.sessions.get(threadId);
    if (s) { await s.deleteThread(threadId); this.sessions.delete(threadId); }
  }

  get stats() {
    const perSession: Record<string, any> = {};
    for (const [tid, s] of this.sessions) perSession[tid] = s.stats;
    return { sessions: this.sessions.size, perSession };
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
