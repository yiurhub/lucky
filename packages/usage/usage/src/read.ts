/** Usage read layer — aggregation queries over the global usage store
 *  (`~/.lucky/usage.db`, schema owned by store.ts). One cached read-only
 *  connection (WAL readers never block the writer); a missing/corrupt db reads
 *  as no rows so the dashboard renders an honest zero instead of erroring. */
import { existsSync } from 'node:fs'
import Database from 'better-sqlite3'
import { usageDbFile } from './store.js'
import { usageGeneration } from './generation.js'

/** One `usage_log` row as stored (see store.ts UsageRow for semantics). */
export interface UsageRec {
  message_id: string
  thread_id: string
  created_at: number
  total_tokens: number | null
  input_tokens: number | null
  output_tokens: number | null
  cache_read: number | null
  cache_write: number | null
  reasoning_tokens: number | null
  model: string | null
  provider: string | null
  latency_ms: number | null
  status_code: number | null
  total_cost_usd: string | null
  task: string | null
}

const COLS =
  'message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, model, provider, latency_ms, status_code, total_cost_usd, task'

export interface ReadFilter {
  from: number
  to: number
  thread?: string
  statusCode?: number
}

type Statement = Database.Statement

let reader: { file: string; db: Database.Database; statements: Map<string, Statement> } | undefined

function dropReader(): void {
  try {
    reader?.db.close()
  } catch {
    /* already closed */
  }
  reader = undefined
}

/** One cached readonly connection; a missing db reads as no rows. */
function readDb(): Database.Database | null {
  const file = usageDbFile()
  if (!existsSync(file)) {
    dropReader()
    return null
  }
  if (reader?.file === file && reader.db.open) return reader.db
  dropReader()
  try {
    reader = { file, db: new Database(file, { readonly: true }), statements: new Map() }
    return reader.db
  } catch {
    return null
  }
}

function statement(db: Database.Database, sql: string): Statement {
  const cached = reader?.db === db ? reader.statements.get(sql) : undefined
  if (cached !== undefined) return cached
  const prepared = db.prepare(sql)
  if (reader?.db === db) {
    if (reader.statements.size >= 64) reader.statements.clear()
    reader.statements.set(sql, prepared)
  }
  return prepared
}

function filterOf(f: ReadFilter): { where: string; params: unknown[] } {
  const conds = ['created_at >= ?', 'created_at <= ?']
  const params: unknown[] = [f.from, f.to]
  if (f.thread) {
    conds.push('thread_id = ?')
    params.push(f.thread)
  }
  if (typeof f.statusCode === 'number') {
    conds.push('status_code = ?')
    params.push(f.statusCode)
  }
  return { where: `WHERE ${conds.join(' AND ')}`, params }
}

/** Memoized row sets keyed by the lower bound + filters; the upper bound is
 *  the live "now" every dashboard passes, so it never changes what can exist
 *  yet. Invalidated by the writer's generation and a short TTL for external
 *  writers. */
interface RowsCacheEntry { gen: number; at: number; rows: UsageRec[] }
const rowsCache = new Map<string, RowsCacheEntry>()
const ROWS_TTL_MS = 2000
const ROWS_CACHE_MAX = 16

/** Rows in [from, to], newest first, with the optional thread/status filters.
 *  Bounded by the caller's window; the dashboards ask for ≤30 days. */
export function readUsageRows(f: ReadFilter): UsageRec[] {
  // A window ending "now" covers everything written so far; keying on the
  // lower bound lets every dashboard panel share the same row set.
  const live = Date.now() - f.to <= 5000
  const key = `${f.thread ?? ''}|${f.statusCode ?? ''}|${f.from}|${live ? '' : f.to}`
  const gen = usageGeneration()
  const hit = rowsCache.get(key)
  if (hit !== undefined && hit.gen === gen && Date.now() - hit.at < ROWS_TTL_MS) return hit.rows
  const db = readDb()
  if (!db) return []
  const conds = ['created_at >= ?']
  const params: unknown[] = [f.from]
  if (!live) {
    conds.push('created_at <= ?')
    params.push(f.to)
  }
  if (f.thread) {
    conds.push('thread_id = ?')
    params.push(f.thread)
  }
  if (typeof f.statusCode === 'number') {
    conds.push('status_code = ?')
    params.push(f.statusCode)
  }
  try {
    const rows = statement(db, `SELECT ${COLS} FROM usage_log WHERE ${conds.join(' AND ')} ORDER BY created_at DESC`)
      .all(...(params as never[])) as UsageRec[]
    if (rowsCache.size >= ROWS_CACHE_MAX) rowsCache.clear()
    rowsCache.set(key, { gen, at: Date.now(), rows })
    return rows
  } catch {
    dropReader()
    return []
  }
}

interface PageCacheEntry { gen: number; at: number; page: { rows: UsageRec[]; total: number } }
const pageCache = new Map<string, PageCacheEntry>()
const PAGES_CACHE_MAX = 32

/** Paged request-log slice — newest first, total before the window. */
export function readUsagePage(f: ReadFilter, page: number, pageSize: number): { rows: UsageRec[]; total: number } {
  const live = Date.now() - f.to <= 5000
  const key = `${f.thread ?? ''}|${f.statusCode ?? ''}|${f.from}|${live ? '' : f.to}|${page}|${pageSize}`
  const gen = usageGeneration()
  const hit = pageCache.get(key)
  if (hit !== undefined && hit.gen === gen && Date.now() - hit.at < ROWS_TTL_MS) return hit.page
  const db = readDb()
  if (!db) return { rows: [], total: 0 }
  const { where, params } = filterOf(f)
  try {
    const total = (
      statement(db, `SELECT COUNT(*) AS n FROM usage_log ${where}`).get(...(params as never[])) as { n: number }
    ).n
    const rows = statement(db, `SELECT ${COLS} FROM usage_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...(params as never[]), pageSize, page * pageSize) as UsageRec[]
    const result = { rows, total }
    if (pageCache.size >= PAGES_CACHE_MAX) pageCache.clear()
    pageCache.set(key, { gen, at: Date.now(), page: result })
    return result
  } catch {
    dropReader()
    return { rows: [], total: 0 }
  }
}
