/** Global usage store — hermes-parity: usage lives in ONE shared db
 *  (`~/.lucky/usage.db`) outside the per-session checkpoints, so clearing or
 *  deleting a session never wipes cumulative usage. A `usage_log` row is
 *  written at EVERY model call (finalizeCallModel). `message_id` (the
 *  assistant message id) is the PRIMARY KEY, so a re-write of the same
 *  message dedups via `INSERT OR IGNORE`. `state_meta` marks the one-time
 *  migration from the legacy per-session usage_log tables. Best-effort: a
 *  write failure is swallowed so usage logging never blocks a turn.
 *
 *  Token semantics: LangChain's `usage_metadata.input_tokens` is TOTAL
 *  (input + cache_read + cache_write) for both Anthropic and OpenAI, so we
 *  store `input_token_semantics = 1` (TOTAL, cc-switch constant). Fresh input
 *  (输入·未命中) is derived at aggregation: input − cache_read − cache_write. */
import { existsSync, mkdirSync, readdirSync } from 'fs';
import { dirname, join } from 'path';
import Database from 'better-sqlite3';
import { getLuckyDir } from '@/config/index.js';
import { dispatch, EVENTS } from '@/services/bootstrap/events.js';
import { getEffectiveModelConfig } from '@/services/providers/providers.js';

/** Provider attribution for an aux usage row (best-effort — null when the
 *  model is unknown or has no config). */
function getEffectiveProvider(model: string): string | null {
  try {
    return getEffectiveModelConfig(model)?.provider ?? null;
  } catch {
    return null;
  }
}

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
  /** Provider the model belongs to (from the model config at write time). */
  provider: string | null;
  /** LLM call latency in ms (measured around the call). */
  latencyMs: number | null;
  /** Call status (200 for a successful completion). */
  statusCode: number | null;
  /** LangChain input_tokens is TOTAL (input + cache_read + cache_write) = 1. */
  inputTokenSemantics: number | null;
  /** Per-component USD costs (TEXT, 6 decimals) computed at write time. */
  inputCostUsd: string | null;
  outputCostUsd: string | null;
  cacheReadCostUsd: string | null;
  cacheWriteCostUsd: string | null;
  totalCostUsd: string | null;
  /** Hermes `session_model_usage.task` parity — which call this was
   *  ("main" for the turn loop, "compact"/"title"/"embedding"/"summarize"
   *  for aux). Null for legacy rows; the stats endpoints fold all together. */
  task: string | null;
}

const MIGRATED_KEY = 'usage_log_migrated_v1';

const BASE_COLUMNS =
  'message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, model';
const EXTRA_COLUMNS =
  'provider, latency_ms, status_code, input_token_semantics, input_cost_usd, output_cost_usd, cache_read_cost_usd, cache_write_cost_usd, total_cost_usd, task';
const COLUMNS = `${BASE_COLUMNS}, ${EXTRA_COLUMNS}`;

let dbPath = '';
let migrated = false;

export function usageDbFile(): string {
  if (!dbPath) dbPath = join(getLuckyDir(), 'usage.db');
  return dbPath;
}

/** Add columns that older usage.db files lack. `CREATE TABLE IF NOT EXISTS`
 *  never adds columns to an existing table, so an existing db gets the new
 *  columns via idempotent ALTER TABLE (checked against PRAGMA table_info). */
function ensureColumns(db: Database.Database): void {
  const cols = new Set((db.prepare(`PRAGMA table_info(usage_log)`).all() as { name: string }[]).map((c) => c.name));
  const adds: [string, string][] = [
    ['provider', 'TEXT'],
    ['latency_ms', 'INTEGER'],
    ['status_code', 'INTEGER'],
    ['input_token_semantics', 'INTEGER'],
    ['input_cost_usd', 'TEXT'],
    ['output_cost_usd', 'TEXT'],
    ['cache_read_cost_usd', 'TEXT'],
    ['cache_write_cost_usd', 'TEXT'],
    ['total_cost_usd', 'TEXT'],
    ['task', 'TEXT'],
  ];
  for (const [name, type] of adds) {
    if (!cols.has(name)) db.exec(`ALTER TABLE usage_log ADD COLUMN ${name} ${type}`);
  }
}

function open(): Database.Database {
  mkdirSync(dirname(usageDbFile()), { recursive: true });
  const db = new Database(usageDbFile());
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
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
    model TEXT,
    provider TEXT,
    latency_ms INTEGER,
    status_code INTEGER,
    input_token_semantics INTEGER,
    input_cost_usd TEXT,
    output_cost_usd TEXT,
    cache_read_cost_usd TEXT,
    cache_write_cost_usd TEXT,
    total_cost_usd TEXT
  )`);
  ensureColumns(db);
  db.exec(`CREATE INDEX IF NOT EXISTS usage_log_thread_ts ON usage_log(thread_id, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS usage_log_created ON usage_log(created_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS state_meta (key TEXT PRIMARY KEY, value TEXT)`);
  return db;
}

/** One-time copy of the legacy per-session usage_log tables (pre-refactor
 *  rows lived inside each session's checkpoints.db and died with it).
 *  Idempotent: the marker is only set after a full pass, and INSERT OR
 *  IGNORE dedups on re-run. Legacy rows carry only the base columns — the
 *  new cost/provider/semantics columns stay NULL. */
function migrateOnce(db: Database.Database): void {
  if (db.prepare('SELECT 1 FROM state_meta WHERE key=?').get(MIGRATED_KEY)) return;
  const insert = db.prepare(`INSERT OR IGNORE INTO usage_log (${BASE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const sessionsDir = join(getLuckyDir(), 'sessions');
  try {
    for (const id of readdirSync(sessionsDir)) {
      const legacy = join(sessionsDir, id, 'checkpoints.db');
      if (!existsSync(legacy)) continue;
      try {
        const ldb = new Database(legacy, { readonly: true });
        try {
          const rows = ldb.prepare(`SELECT ${BASE_COLUMNS} FROM usage_log`).all() as Record<string, unknown>[];
          for (const r of rows) {
            insert.run(
              r.message_id,
              r.thread_id ?? id,
              r.created_at,
              r.total_tokens,
              r.input_tokens,
              r.output_tokens,
              r.cache_read,
              r.cache_write,
              r.reasoning_tokens,
              r.model
            );
          }
        } finally {
          ldb.close();
        }
      } catch {
        /* unreadable / cold db — skip */
      }
    }
  } catch {
    /* sessions dir missing — nothing to migrate */
  }
  db.prepare("INSERT OR IGNORE INTO state_meta (key, value) VALUES (?, '1')").run(MIGRATED_KEY);
  migrated = true;
}

function withDb<T>(fn: (db: Database.Database) => T): T | undefined {
  let db: Database.Database | undefined;
  try {
    db = open();
    if (!migrated) migrateOnce(db);
    return fn(db);
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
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
    provider: r.provider as string | null,
    latencyMs: r.latency_ms as number | null,
    statusCode: r.status_code as number | null,
    inputTokenSemantics: r.input_token_semantics as number | null,
    inputCostUsd: r.input_cost_usd as string | null,
    outputCostUsd: r.output_cost_usd as string | null,
    cacheReadCostUsd: r.cache_read_cost_usd as string | null,
    cacheWriteCostUsd: r.cache_write_cost_usd as string | null,
    totalCostUsd: r.total_cost_usd as string | null,
    task: (r.task as string | null) ?? null,
  };
}

export function writeUsageRow(threadId: string, row: UsageRow): void {
  if (!threadId || !row.messageId) return;
  withDb((db) => {
    const info = db
      .prepare(
        `INSERT OR IGNORE INTO usage_log (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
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
        row.provider,
        row.latencyMs,
        row.statusCode,
        row.inputTokenSemantics,
        row.inputCostUsd,
        row.outputCostUsd,
        row.cacheReadCostUsd,
        row.cacheWriteCostUsd,
        row.totalCostUsd,
        row.task
      );
    if (info.changes > 0) dispatch(EVENTS.USAGE_RECORDED);
  });
}

/** Batch insert — prune-time backfill for legacy / missed rows. */
export function writeUsageRows(rows: UsageRow[]): void {
  if (!rows.length) return;
  withDb((db) => {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO usage_log (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const tx = db.transaction((rs: UsageRow[]) => {
      let inserted = 0;
      for (const r of rs)
        {inserted += insert.run(
          r.messageId,
          r.threadId,
          r.createdAt,
          r.totalTokens,
          r.inputTokens,
          r.outputTokens,
          r.cacheRead,
          r.cacheWrite,
          r.reasoningTokens,
          r.model,
          r.provider,
          r.latencyMs,
          r.statusCode,
          r.inputTokenSemantics,
          r.inputCostUsd,
          r.outputCostUsd,
          r.cacheReadCostUsd,
          r.cacheWriteCostUsd,
          r.totalCostUsd,
          r.task
        ).changes;}
      return inserted;
    });
    if (tx(rows) > 0) dispatch(EVENTS.USAGE_RECORDED);
  });
}

export function loadUsageRows(threadId: string): UsageRow[] {
  return (
    withDb((db) =>
      (
        db
          .prepare(`SELECT ${COLUMNS} FROM usage_log WHERE thread_id = ? ORDER BY created_at ASC`)
          .all(threadId) as Record<string, unknown>[]
      ).map(toRow)
    ) ?? []
  );
}

export function loadAllUsageRows(): UsageRow[] {
  return (
    withDb((db) =>
      (db.prepare(`SELECT ${COLUMNS} FROM usage_log ORDER BY created_at ASC`).all() as Record<string, unknown>[]).map(
        toRow
      )
    ) ?? []
  );
}

/** Record an AUXILIARY LLM call (compression summary / title / embedding —
 *  Hermes `aux_accounting.py` `record_aux_usage(task=...)` parity). The aux
 *  kind goes in the dedicated `task` column (Hermes `session_model_usage.task`)
 *  so stats can split main-loop vs aux calls; the messageId stays the real
 *  response id (deduped per call). Best-effort: a write failure is swallowed. */
export function recordAuxUsage(
  threadId: string,
  kind: 'compact' | 'title' | 'embedding' | 'summarize',
  response: any,
  model?: string | null
): void {
  try {
    const usage = response?.usage_metadata ?? {};
    const msgId = String(response?.id ?? `aux_${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    const totalTok =
      typeof usage.total_tokens === 'number'
        ? usage.total_tokens
        : (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0);
    writeUsageRow(threadId, {
      messageId: msgId,
      threadId,
      createdAt: Date.now(),
      totalTokens: totalTok,
      inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : null,
      outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : null,
      cacheRead:
        typeof usage.input_token_details?.cache_read === 'number' ? usage.input_token_details.cache_read : null,
      cacheWrite:
        typeof usage.input_token_details?.cache_creation === 'number' ? usage.input_token_details.cache_creation : null,
      reasoningTokens: null,
      model: model ?? null,
      provider: model ? getEffectiveProvider(model) : null,
      latencyMs: null,
      statusCode: 200,
      inputTokenSemantics: typeof usage.input_tokens === 'number' ? 1 : null,
      inputCostUsd: null,
      outputCostUsd: null,
      cacheReadCostUsd: null,
      cacheWriteCostUsd: null,
      totalCostUsd: null,
      task: kind,
    });
  } catch {
    /* audit-only — never break the aux call */
  }
}
