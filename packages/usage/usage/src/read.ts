/** Usage read layer — aggregation queries over the global usage store
 *  (`~/.lucky/usage.db`, schema owned by store.ts). One cached read-only
 *  connection (WAL readers never block the writer); a missing/corrupt db reads
 *  as no rows so the dashboard renders an honest zero instead of erroring. */
import { statSync } from 'node:fs'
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

/** Fold projection — only the columns the dashboard aggregate folds read. */
export interface UsageFoldRec {
  thread_id: string
  created_at: number
  total_tokens: number | null
  input_tokens: number | null
  output_tokens: number | null
  cache_read: number | null
  cache_write: number | null
  reasoning_tokens: number | null
  total_cost_usd: string | null
}

/** Stats projection — only what the provider/model grouping reads. */
export interface UsageStatsRec {
  provider: string | null
  model: string | null
  total_tokens: number | null
  input_tokens: number | null
  output_tokens: number | null
  status_code: number | null
  total_cost_usd: string | null
  latency_ms: number | null
}

const COLS =
  'message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, model, provider, latency_ms, status_code, total_cost_usd, task'
const FOLD_COLS =
  'thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, total_cost_usd'
const STATS_COLS =
  'provider, model, total_tokens, input_tokens, output_tokens, status_code, total_cost_usd, latency_ms'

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

const STAT_CHECK_MS = 500
interface DataStamp {
  gen: number
  at: number
  file: string
  part: string
  version: number
}
let dataStamp: DataStamp | undefined

function fileStampOf(file: string): string {
  try {
    const s = statSync(file)
    let wal = ''
    try {
      const w = statSync(`${file}-wal`)
      wal = `:${w.mtimeMs}:${w.size}`
    } catch {
      /* no WAL sidecar */
    }
    return `${s.mtimeMs}:${s.size}${wal}`
  } catch {
    return 'missing'
  }
}

/** Monotonic cache stamp: bumps whenever the writer moves its generation, the
 *  db path changes, or (probed at most every STAT_CHECK_MS together with the
 *  path) the db or its WAL sidecar changes. Warm reads compare the cached
 *  generation and number — no env/path lookup, stat, or string allocation. */
function stampOf(): number {
  const gen = usageGeneration()
  const now = Date.now()
  const hit = dataStamp
  if (hit !== undefined && hit.gen === gen) {
    const elapsed = now - hit.at
    if (elapsed >= 0 && elapsed < STAT_CHECK_MS) return hit.version
  }
  const file = usageDbFile()
  const part = fileStampOf(file)
  if (hit !== undefined && hit.gen === gen && hit.file === file && hit.part === part) {
    hit.at = now
    return hit.version
  }
  const version = hit === undefined ? 1 : hit.version + 1
  dataStamp = { gen, at: now, file, part, version }
  return version
}

interface CacheEntry<T> { stamp: number; value: T }
interface ReadCache<T> { entries: Map<string, CacheEntry<T>>; max: number }

function newCache<T>(max: number): ReadCache<T> {
  return { entries: new Map(), max }
}

function cached<T>(cache: ReadCache<T>, key: string, load: () => { value: T; cache: boolean }): T {
  const stamp = stampOf()
  const hit = cache.entries.get(key)
  if (hit !== undefined && hit.stamp === stamp) return hit.value
  const { value, cache: keep } = load()
  if (!keep) return value
  if (cache.entries.size >= cache.max) cache.entries.clear()
  cache.entries.set(key, { stamp, value })
  return value
}

/** Rows in [from, to], newest first, selecting only `cols` for the caller. */
function readProjected<T>(cache: ReadCache<T[]>, cols: string, f: ReadFilter): T[] {
  // A window ending "now" covers everything written so far; keying on the
  // lower bound lets every dashboard panel share the same row set.
  const live = Date.now() - f.to <= 5000
  const key = `${f.thread ?? ''}|${f.statusCode ?? ''}|${f.from}|${live ? '' : f.to}`
  return cached(cache, key, () => {
    const db = readDb()
    if (!db) return { value: [], cache: false }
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
      const rows = statement(db, `SELECT ${cols} FROM usage_log WHERE ${conds.join(' AND ')} ORDER BY created_at DESC`)
        .all(...(params as never[])) as T[]
      return { value: rows, cache: true }
    } catch {
      dropReader()
      return { value: [], cache: false }
    }
  })
}

const rowsCache = newCache<UsageRec[]>(16)
const foldCache = newCache<UsageFoldRec[]>(16)
const statsCache = newCache<UsageStatsRec[]>(16)

/** Rows in [from, to], newest first, with the optional thread/status filters.
 *  Bounded by the caller's window; the dashboards ask for ≤30 days. */
export function readUsageRows(f: ReadFilter): UsageRec[] {
  return readProjected(rowsCache, COLS, f)
}

/** Compact newest-first rows for the dashboard folds (aggregate/session/trends). */
export function readUsageFoldRows(f: ReadFilter): UsageFoldRec[] {
  return readProjected(foldCache, FOLD_COLS, f)
}

/** Compact newest-first rows for provider/model stats grouping. */
export function readUsageStatsRows(f: ReadFilter): UsageStatsRec[] {
  return readProjected(statsCache, STATS_COLS, f)
}

const pageCache = newCache<{ rows: UsageRec[]; total: number }>(32)

/** Paged request-log slice — newest first, total before the window. */
export function readUsagePage(f: ReadFilter, page: number, pageSize: number): { rows: UsageRec[]; total: number } {
  const live = Date.now() - f.to <= 5000
  const key = `${f.thread ?? ''}|${f.statusCode ?? ''}|${f.from}|${live ? '' : f.to}|${page}|${pageSize}`
  return cached(pageCache, key, () => {
    const db = readDb()
    if (!db) return { value: { rows: [], total: 0 }, cache: false }
    const { where, params } = filterOf(f)
    try {
      const total = (
        statement(db, `SELECT COUNT(*) AS n FROM usage_log ${where}`).get(...(params as never[])) as { n: number }
      ).n
      const rows = statement(db, `SELECT ${COLS} FROM usage_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
        .all(...(params as never[]), pageSize, page * pageSize) as UsageRec[]
      return { value: { rows, total }, cache: true }
    } catch {
      dropReader()
      return { value: { rows: [], total: 0 }, cache: false }
    }
  })
}
