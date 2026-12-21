/** Usage read layer — aggregation queries over the global usage store
 *  (`~/.lucky/usage.db`, schema owned by store.ts). One cached read-only
 *  connection (WAL readers never block the writer); a missing/corrupt db reads
 *  as no rows so the dashboard renders an honest zero instead of erroring. */
import { existsSync } from 'node:fs'
import Database from 'better-sqlite3'
import { usageDbFile } from './store.js'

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

let reader: { file: string; db: Database.Database } | undefined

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
    reader = { file, db: new Database(file, { readonly: true }) }
    return reader.db
  } catch {
    return null
  }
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

/** Rows in [from, to], newest first, with the optional thread/status filters.
 *  Bounded by the caller's window; the dashboards ask for ≤30 days. */
export function readUsageRows(f: ReadFilter): UsageRec[] {
  const db = readDb()
  if (!db) return []
  const { where, params } = filterOf(f)
  try {
    return db
      .prepare(`SELECT ${COLS} FROM usage_log ${where} ORDER BY created_at DESC`)
      .all(...(params as never[])) as UsageRec[]
  } catch {
    dropReader()
    return []
  }
}

/** Paged request-log slice — newest first, total before the window. */
export function readUsagePage(f: ReadFilter, page: number, pageSize: number): { rows: UsageRec[]; total: number } {
  const db = readDb()
  if (!db) return { rows: [], total: 0 }
  const { where, params } = filterOf(f)
  try {
    const total = (
      db.prepare(`SELECT COUNT(*) AS n FROM usage_log ${where}`).get(...(params as never[])) as { n: number }
    ).n
    const rows = db
      .prepare(`SELECT ${COLS} FROM usage_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...(params as never[]), pageSize, page * pageSize) as UsageRec[]
    return { rows, total }
  } catch {
    dropReader()
    return { rows: [], total: 0 }
  }
}
