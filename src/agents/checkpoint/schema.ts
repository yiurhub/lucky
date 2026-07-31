/** Schema bootstrap for the per-thread checkpoint db. Opens / creates the
 *  six tables (checkpoints + writes + usage_log + messages_fts +
 *  messages_fts_trigram + messages archive) and sets WAL pragmas. Idempotent. */
import Database from "better-sqlite3";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import { SESSIONS_DIR, dbPath } from "./codec.js";

export function openDb(threadId: string): Database.Database {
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
  // Per-message usage log — pruneOldCheckpoints copies each assistant
  // message's usage_metadata here before deleting old checkpoints, so
  // cumulative usage survives the prune. message_id is the dedup key.
  // `model` + `reasoning_tokens` are additive (C2): written per-LLM-call by
  // writeUsageRow, backfilled at prune for pre-C2 rows.
  db.exec(`CREATE TABLE IF NOT EXISTS usage_log (
    message_id TEXT NOT NULL PRIMARY KEY,
    thread_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    total_tokens INTEGER,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read INTEGER,
    cache_write INTEGER,
    reasoning_tokens INTEGER,
    model TEXT
  )`);
  // Additive reconcile for DBs created before C2 — guarded so the ALTER only
  // runs on columns that are genuinely missing (same pattern the checkpoint
  // layer uses for the message-archive migration).
  {
    const cols = (db.prepare("PRAGMA table_info(usage_log)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes("reasoning_tokens")) db.exec("ALTER TABLE usage_log ADD COLUMN reasoning_tokens INTEGER");
    if (!cols.includes("model")) db.exec("ALTER TABLE usage_log ADD COLUMN model TEXT");
  }
  db.exec(`CREATE INDEX IF NOT EXISTS usage_log_thread_ts ON usage_log(thread_id, created_at)`);
  // Session Archive FTS5 — verbatim transcript search for cold recall.
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    message_id UNINDEXED,
    thread_id UNINDEXED,
    role UNINDEXED,
    created_at UNINDEXED,
    content,
    tokenize = 'unicode61 remove_diacritics 1'
  )`);
  // CJK sidecar — trigram tokenizes 3-char substrings so CJK (no inter-word
  // spaces) finds; kept as a separate table rather than replacing unicode61
  // because trigram's ≥3-char floor would silently drop short Latin tokens.
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts_trigram USING fts5(
    message_id UNINDEXED,
    thread_id UNINDEXED,
    role UNINDEXED,
    created_at UNINDEXED,
    content,
    tokenize = 'trigram'
  )`);
  // Permanent message archive — every message once by id, deflated, never
  // pruned; the transcript that survives compaction and checkpoint pruning.
  db.exec(`CREATE TABLE IF NOT EXISTS messages (
    message_id TEXT NOT NULL PRIMARY KEY,
    thread_id TEXT NOT NULL,
    role TEXT,
    message BLOB NOT NULL,
    created_at INTEGER
  )`);
  return db;
}