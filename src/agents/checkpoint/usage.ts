/** Per-LLM-call usage logging — the canonical attribution primitive (C2).
 *  A `usage_log` row is written at EVERY model call (finalizeCallModel) so
 *  cumulative usage is current before any checkpoint prune runs; the
 *  prune-time INSERT in prune.ts stays as backfill for legacy / missed rows.
 *  `message_id` (the assistant message id) is the PRIMARY KEY, so a re-write
 *  of the same message dedups via `INSERT OR IGNORE`. Uses the standalone
 *  `openDb` (sync better-sqlite3) — same open/close-per-op pattern as
 *  `persistCheckpoint`. Best-effort: a write failure is swallowed so usage
 *  logging never blocks a turn. */
import { openDb } from "./schema.js";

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

export function writeUsageRow(threadId: string, row: UsageRow): void {
  if (!threadId || !row.messageId) return;
  let db;
  try { db = openDb(threadId); } catch { return; }
  try {
    db.prepare(
      `INSERT OR IGNORE INTO usage_log
       (message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, model)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
  } catch { /* usage logging never blocks a turn */ } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}
