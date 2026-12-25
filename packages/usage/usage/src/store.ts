/** Global usage store — hermes-parity: usage lives in ONE shared db
 *  (`~/.lucky/usage.db`) outside any session tree, so clearing or deleting a
 *  session never wipes cumulative usage. One row is written per LLM call; on
 *  the dsh path the `assistant/message` firehose event carries the step's
 *  TokenUsage (one step = one model call, dsh keeps no separate usage record).
 *  `message_id` is the PRIMARY KEY (the assistant message id), so replayed or
 *  re-folded events dedup via INSERT OR IGNORE. Best-effort: a write failure
 *  is swallowed so usage logging never blocks a turn.
 *
 *  Token semantics: `input_tokens` is stored TOTAL (input + cache_read +
 *  cache_write, cc-switch constant `input_token_semantics = 1`), so fresh
 *  input (输入·未命中) is derived at aggregation as input − cache_read −
 *  cache_write. dsh's TokenUsage arrives DISJOINT (its `inputTokens` is
 *  uncached input only) — the caller re-adds the cache buckets before writing. */
import { existsSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import Database from 'better-sqlite3'
import { getLuckyDir } from '@lucky/home-paths'
import { dispatch, EVENTS } from '@lucky/events'
import { bumpUsageGeneration } from './generation.js'

export interface UsageRow {
  messageId: string
  createdAt: number
  totalTokens: number | null
  inputTokens: number | null
  outputTokens: number | null
  cacheRead: number | null
  cacheWrite: number | null
  reasoningTokens: number | null
  /** Model id the provider reported (per-model attribution). */
  model: string | null
  /** Provider the model belongs to (resolved at write time). */
  provider: string | null
  /** LLM call latency in ms (null when the tap can't measure it). */
  latencyMs: number | null
  /** Call status (200 for a successful completion). */
  statusCode: number | null
  /** input_tokens is TOTAL (input + cache_read + cache_write) = 1. */
  inputTokenSemantics: number | null
  /** Per-component USD costs (TEXT, 6 decimals) computed at write time. */
  inputCostUsd: string | null
  outputCostUsd: string | null
  cacheReadCostUsd: string | null
  cacheWriteCostUsd: string | null
  totalCostUsd: string | null
  /** Which call this was ("main" for the turn loop, "compact"/"title"/…). */
  task: string | null
}

const COLUMNS =
  'message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, model, provider, latency_ms, status_code, input_token_semantics, input_cost_usd, output_cost_usd, cache_read_cost_usd, cache_write_cost_usd, total_cost_usd, task'
const INSERT_SQL = `INSERT OR IGNORE INTO usage_log (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

interface DbFileMemo {
  userProfile: string | undefined
  home: string | undefined
  homeDrive: string | undefined
  homePath: string | undefined
  file: string
}
let dbFileMemo: DbFileMemo | undefined

/** The db path is read on every cache probe; resolving it through `homedir()`
 *  and two path joins cost microseconds per read. Cache it against the home
 *  environment so a moved home (or a test switching homes) still resolves. */
export function usageDbFile(): string {
  const userProfile = process.env.USERPROFILE
  const home = process.env.HOME
  const homeDrive = process.env.HOMEDRIVE
  const homePath = process.env.HOMEPATH
  const hit = dbFileMemo
  if (
    hit !== undefined
    && hit.userProfile === userProfile
    && hit.home === home
    && hit.homeDrive === homeDrive
    && hit.homePath === homePath
  ) return hit.file
  const file = join(getLuckyDir(), 'usage.db')
  dbFileMemo = { userProfile, home, homeDrive, homePath, file }
  return file
}

/** Add columns that older usage.db files lack. `CREATE TABLE IF NOT EXISTS`
 *  never adds columns to an existing table, so an existing db gets new
 *  columns via idempotent ALTER TABLE (checked against PRAGMA table_info). */
function ensureColumns(db: Database.Database): void {
  const cols = new Set((db.prepare('PRAGMA table_info(usage_log)').all() as { name: string }[]).map(c => c.name))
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
  ]
  for (const [name, type] of adds) {
    if (!cols.has(name)) db.exec(`ALTER TABLE usage_log ADD COLUMN ${name} ${type}`)
  }
}

let writer: { file: string; db: Database.Database; insert: Database.Statement } | undefined

/** The process's one write connection — reopening and re-running the schema
 *  on every model call was the hot-path cost; WAL keeps one handle safe. */
function open(): { file: string; db: Database.Database; insert: Database.Statement } {
  const file = usageDbFile()
  if (writer?.file === file && writer.db.open && existsSync(file)) return writer
  try {
    writer?.db.close()
  } catch {
    /* already closed */
  }
  writer = undefined
  mkdirSync(dirname(file), { recursive: true })
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 5000')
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
    total_cost_usd TEXT,
    task TEXT
  )`)
  ensureColumns(db)
  db.exec('CREATE INDEX IF NOT EXISTS usage_log_thread_ts ON usage_log(thread_id, created_at)')
  db.exec('CREATE INDEX IF NOT EXISTS usage_log_created ON usage_log(created_at)')
  db.exec(`CREATE INDEX IF NOT EXISTS usage_log_fold ON usage_log(
    created_at, thread_id, total_tokens, input_tokens, output_tokens,
    cache_read, cache_write, reasoning_tokens, total_cost_usd
  )`)
  writer = { file, db, insert: db.prepare(INSERT_SQL) }
  return writer
}

/** Write one per-LLM-call row (INSERT OR IGNORE on message_id). */
export function writeUsageRow(threadId: string, row: UsageRow): void {
  if (!threadId || !row.messageId) return
  try {
    const { insert } = open()
    const info = insert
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
        row.task,
      )
    if (info.changes > 0) {
      bumpUsageGeneration()
      dispatch(EVENTS.USAGE_RECORDED)
    }
  } catch {
    /* audit-only — a usage write never blocks the turn */
  }
}
