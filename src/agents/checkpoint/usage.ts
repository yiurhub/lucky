/** Global usage store — hermes-parity: usage lives in ONE shared db
 *  (`~/.lucky/usage.db`) outside the per-session checkpoints, so clearing or
 *  deleting a session never wipes cumulative usage. A `usage_log` row is
 *  written at EVERY model call (finalizeCallModel). `message_id` (the
 *  assistant message id) is the PRIMARY KEY, so a re-write of the same
 *  message dedups via `INSERT OR IGNORE`. `state_meta` marks the one-time
 *  migration from the legacy per-session usage_log tables. Best-effort: a
 *  write failure is swallowed so usage logging never blocks a turn. */
import Database from "better-sqlite3";
import { existsSync, mkdirSync, readdirSync } from "fs";
import { dirname, join } from "path";
import { getLuckyDir } from "@/config/index.js";

export interface UsageRow {
  messageId: string;
  threadId: string;
  createdAt: number;
  totalTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reasoningTokens: number | null;
  /** Model id from response_metadata.model_name — per-model attribution. */
  model: string | null;
}

const MIGRATED_KEY = "usage_log_migrated_v1";

const COLUMNS = "message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, model";

let dbPath = "";
let migrated = false;

export function usageDbFile(): string {
  if (!dbPath) dbPath = join(getLuckyDir(), "usage.db");
  return dbPath;
}

function open(): Database.Database {
  mkdirSync(dirname(usageDbFile()), { recursive: true });
  const db = new Database(usageDbFile());
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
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
  db.exec(`CREATE INDEX IF NOT EXISTS usage_log_thread_ts ON usage_log(thread_id, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS usage_log_created ON usage_log(created_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS state_meta (key TEXT PRIMARY KEY, value TEXT)`);
  return db;
}

/** One-time copy of the legacy per-session usage_log tables (pre-refactor
 *  rows lived inside each session's checkpoints.db and died with it).
 *  Idempotent: the marker is only set after a full pass, and INSERT OR
 *  IGNORE dedups on re-run. */
function migrateOnce(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM state_meta WHERE key=?").get(MIGRATED_KEY)) return;
  const insert = db.prepare(
    `INSERT OR IGNORE INTO usage_log (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const sessionsDir = join(getLuckyDir(), "sessions");
  try {
    for (const id of readdirSync(sessionsDir)) {
      const legacy = join(sessionsDir, id, "checkpoints.db");
      if (!existsSync(legacy)) continue;
      try {
        const ldb = new Database(legacy, { readonly: true });
        try {
          const rows = ldb.prepare(`SELECT ${COLUMNS} FROM usage_log`).all() as Record<string, unknown>[];
          for (const r of rows) {
            insert.run(r.message_id, r.thread_id ?? id, r.created_at, r.total_tokens, r.input_tokens, r.output_tokens, r.cache_read, r.cache_write, r.reasoning_tokens, r.model);
          }
        } finally { ldb.close(); }
      } catch { /* unreadable / cold db — skip */ }
    }
  } catch { /* sessions dir missing — nothing to migrate */ }
  db.prepare("INSERT OR IGNORE INTO state_meta (key, value) VALUES (?, '1')").run(MIGRATED_KEY);
  migrated = true;
}

function withDb<T>(fn: (db: Database.Database) => T): T | undefined {
  let db: Database.Database | undefined;
  try {
    db = open();
    if (!migrated) migrateOnce(db);
    return fn(db);
  } catch { return undefined; } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

function toRow(r: Record<string, unknown>): UsageRow {
  return {
    messageId: r.message_id as string,
    threadId: r.thread_id as string,
    createdAt: r.created_at as number,
    totalTokens: r.total_tokens as number | null,
    inputTokens: r.input_tokens as number | null,
    outputTokens: r.output_tokens as number | null,
    cacheRead: r.cache_read as number | null,
    cacheWrite: r.cache_write as number | null,
    reasoningTokens: r.reasoning_tokens as number | null,
    model: r.model as string | null,
  };
}

export function writeUsageRow(threadId: string, row: UsageRow): void {
  if (!threadId || !row.messageId) return;
  withDb((db) => {
    db.prepare(
      `INSERT OR IGNORE INTO usage_log (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      row.messageId,
      threadId,
      row.createdAt,
      row.totalTokens,
      row.inputTokens,
      row.outputTokens,
      row.cacheRead,
      row.cacheWrite,
      row.reasoningTokens,
      row.model,
    );
  });
}

/** Batch insert — prune-time backfill for legacy / missed rows. */
export function writeUsageRows(rows: UsageRow[]): void {
  if (!rows.length) return;
  withDb((db) => {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO usage_log (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const tx = db.transaction((rs: UsageRow[]) => {
      for (const r of rs) insert.run(r.messageId, r.threadId, r.createdAt, r.totalTokens, r.inputTokens, r.outputTokens, r.cacheRead, r.cacheWrite, r.reasoningTokens, r.model);
    });
    tx(rows);
  });
}

export function loadUsageRows(threadId: string): UsageRow[] {
  return withDb((db) =>
    (db.prepare(`SELECT ${COLUMNS} FROM usage_log WHERE thread_id = ? ORDER BY created_at ASC`).all(threadId) as Record<string, unknown>[]).map(toRow),
  ) ?? [];
}

export function loadAllUsageRows(): UsageRow[] {
  return withDb((db) =>
    (db.prepare(`SELECT ${COLUMNS} FROM usage_log ORDER BY created_at ASC`).all() as Record<string, unknown>[]).map(toRow),
  ) ?? [];
}
