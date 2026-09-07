/** Usage read layer — aggregation queries over the global usage store
 *  (`~/.lucky/usage.db`, schema owned by store.ts). Read-only connections
 *  (WAL readers never block the writer); a missing/corrupt db reads as no
 *  rows so the dashboard renders an honest zero instead of erroring. */
import Database from 'better-sqlite3';
import { usageDbFile } from './store.js';

/** One `usage_log` row as stored (see store.ts UsageRow for semantics). */
export interface UsageRec {
  message_id: string;
  thread_id: string;
  created_at: number;
  total_tokens: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read: number | null;
  cache_write: number | null;
  reasoning_tokens: number | null;
  model: string | null;
  provider: string | null;
  latency_ms: number | null;
  status_code: number | null;
  total_cost_usd: string | null;
  task: string | null;
}

const COLS =
  'message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, model, provider, latency_ms, status_code, total_cost_usd, task';

export interface ReadFilter {
  from: number;
  to: number;
  thread?: string;
  statusCode?: number;
}

/** Rows in [from, to], newest first, with the optional thread/status filters.
 *  Bounded by the caller's window; the dashboards ask for ≤30 days. */
export function readUsageRows(f: ReadFilter): UsageRec[] {
  let db: Database.Database | undefined;
  try {
    db = new Database(usageDbFile(), { readonly: true });
    const conds = ['created_at >= ?', 'created_at <= ?'];
    const params: unknown[] = [f.from, f.to];
    if (f.thread) {
      conds.push('thread_id = ?');
      params.push(f.thread);
    }
    if (typeof f.statusCode === 'number') {
      conds.push('status_code = ?');
      params.push(f.statusCode);
    }
    return db
      .prepare(`SELECT ${COLS} FROM usage_log WHERE ${conds.join(' AND ')} ORDER BY created_at DESC`)
      .all(...(params as never[])) as UsageRec[];
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/** Paged request-log slice — newest first, total before the window. */
export function readUsagePage(
  f: ReadFilter,
  page: number,
  pageSize: number
): { rows: UsageRec[]; total: number } {
  let db: Database.Database | undefined;
  try {
    db = new Database(usageDbFile(), { readonly: true });
    const conds = ['created_at >= ?', 'created_at <= ?'];
    const params: unknown[] = [f.from, f.to];
    if (f.thread) {
      conds.push('thread_id = ?');
      params.push(f.thread);
    }
    if (typeof f.statusCode === 'number') {
      conds.push('status_code = ?');
      params.push(f.statusCode);
    }
    const where = `WHERE ${conds.join(' AND ')}`;
    const total = (
      db.prepare(`SELECT COUNT(*) AS n FROM usage_log ${where}`).get(...(params as never[])) as { n: number }
    ).n;
    const rows = db
      .prepare(`SELECT ${COLS} FROM usage_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...(params as never[]), pageSize, page * pageSize) as UsageRec[];
    return { rows, total };
  } catch {
    return { rows: [], total: 0 };
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}
