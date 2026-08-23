import { __esmMin } from "../../../_virtual/_rolldown/runtime.mjs";
import { SESSIONS_DIR, dbPath, init_codec } from "./codec.mjs";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import Database from "better-sqlite3";
//#region src/agents/checkpoint/schema.ts
/** Schema bootstrap for the per-thread checkpoint db. Opens / creates the
*  five tables (checkpoints + writes + messages_fts + messages_fts_trigram +
*  messages archive) and sets WAL pragmas. Idempotent. Usage lives in the
*  global usage.db (agents/checkpoint/usage.ts), not here. */
function openDb(threadId) {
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
	db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    message_id UNINDEXED,
    thread_id UNINDEXED,
    role UNINDEXED,
    created_at UNINDEXED,
    content,
    tokenize = 'unicode61 remove_diacritics 1'
  )`);
	db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts_trigram USING fts5(
    message_id UNINDEXED,
    thread_id UNINDEXED,
    role UNINDEXED,
    created_at UNINDEXED,
    content,
    tokenize = 'trigram'
  )`);
	db.exec(`CREATE TABLE IF NOT EXISTS messages (
    message_id TEXT NOT NULL PRIMARY KEY,
    thread_id TEXT NOT NULL,
    role TEXT,
    message BLOB NOT NULL,
    created_at INTEGER
  )`);
	return db;
}
var init_schema = __esmMin((() => {
	init_codec();
}));
//#endregion
init_schema();
export { init_schema, openDb };
