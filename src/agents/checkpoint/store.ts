/** Process-wide SqliteSaver: owns per-thread SQLite handles and exposes
 *  deleteThread (session reset) + stats (health probe). The hand-rolled
 *  loop persists via the standalone persistCheckpoint / readLatestCheckpoint
 *  helpers (direct SQL), so this no longer implements the LangGraph
 *  BaseCheckpointSaver put/getTuple surface. */
import Database from "better-sqlite3";
import { openDb } from "./schema.js";

class SessionStore {
  private db: Database.Database;

  constructor(readonly threadId: string) {
    this.db = openDb(threadId);
  }

  deleteThread(): void {
    this.db.prepare("DELETE FROM checkpoints WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM writes WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM usage_log WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM messages WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM messages_fts WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM messages_fts_trigram WHERE thread_id=?").run(this.threadId);
  }

  close(): void {
    this.db.close();
  }
}

export class SqliteSaver {
  private stores = new Map<string, SessionStore>();

  private store(threadId: string): SessionStore {
    let s = this.stores.get(threadId);
    if (!s) { s = new SessionStore(threadId); this.stores.set(threadId, s); }
    return s;
  }

  async deleteThread(threadId: string): Promise<void> {
    // get-or-create the store so resetSession wipes the on-disk
    // checkpoints/writes/messages/messages_fts rows even when the session
    // was last touched by a now-defunct serve process or deleted out from
    // under a live handle.
    const s = this.store(threadId);
    s.deleteThread();
    s.close();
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