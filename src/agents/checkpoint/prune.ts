/** Pruning: for each checkpoint outside the kept window, extract per-message
 *  usage into the global usage store (agents/checkpoint/usage.ts), then DELETE
 *  the row. The latest checkpoint is kept so cold-start reads still find live
 *  state; the parent chain breaks at the deletion boundary, fine since chat
 *  sessions always resume from the head. No VACUUM here — VACUUM takes an
 *  exclusive lock and would block the live SessionStore's writes (cascading
 *  into API 503s under load). The user runs VACUUM via `bin/migrate.mjs`
 *  during a quiet window. */
import { openDb } from './schema.js';
import { decodeCheckpoint, encodeCheckpoint } from './codec.js';
import { writeUsageRows, type UsageRow } from './usage.js';

export const KEEP_RECENT_CHECKPOINTS = 1;

export interface PruneResult {
  threadId: string;
  totalRows: number;
  prunedRows: number;
  prunedWrites: number;
  usageRows: number;
  bytesBefore: number;
  bytesAfter: number;
}

export function pruneOldCheckpoints(threadId: string, keepRecent = KEEP_RECENT_CHECKPOINTS): PruneResult {
  const db = openDb(threadId);
  try {
    const bytesBefore = (
      db.prepare('SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()').get() as {
        b: number;
      }
    ).b;
    const rows = db
      .prepare(
        `SELECT rowid, checkpoint_id, checkpoint, created_at FROM checkpoints
       WHERE thread_id = ? AND checkpoint IS NOT NULL
       ORDER BY created_at ASC`
      )
      .all(threadId) as Array<{
      rowid: number;
      checkpoint_id: string;
      checkpoint: Buffer | string;
      created_at: number;
    }>;

    const keepIds = new Set(
      (
        db
          .prepare(
            `SELECT checkpoint_id FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL
         ORDER BY created_at DESC LIMIT ?`
          )
          .all(threadId, keepRecent) as Array<{ checkpoint_id: string }>
      ).map((r) => r.checkpoint_id)
    );

    const deleteRow = db.prepare(`DELETE FROM checkpoints WHERE rowid = ?`);
    const deleteOrphanWrites = db.prepare(
      `DELETE FROM writes WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`
    );

    const usageToMigrate: UsageRow[] = [];
    let prunedRows = 0;
    let usageRows = 0;
    let prunedWrites = 0;
    const tx = db.transaction(() => {
      for (const row of rows) {
        if (keepIds.has(row.checkpoint_id)) continue;
        // usage_metadata is the LangChain-standard field on AI responses (same
        // path for a live BaseMessage or a serialised {lc:1,kwargs} dict). The
        // id is at kwargs.id (or kwargs.additional_kwargs.id) — NOT `id`, which
        // holds the lc constructor path.
        let cp: any;
        try {
          cp = decodeCheckpoint(row.checkpoint);
        } catch {
          cp = null;
        }
        if (cp) {
          const rawMsgs = cp?.channel_values?.messages;
          const messages: any[] = Array.isArray(rawMsgs) ? rawMsgs : [];
          for (const m of messages) {
            const um = m?.usage_metadata ?? m?.kwargs?.usage_metadata;
            if (!um) continue;
            const id = m?.kwargs?.id ?? m?.kwargs?.additional_kwargs?.id;
            if (typeof id !== 'string' || !id) continue;
            const details = um.output_token_details ?? {};
            const reasoningTokens =
              typeof details.reasoning_tokens === 'number'
                ? details.reasoning_tokens
                : typeof details.reasoning === 'number'
                  ? details.reasoning
                  : null;
            const model = m?.response_metadata?.model_name ?? m?.kwargs?.response_metadata?.model_name ?? null;
            usageToMigrate.push({
              messageId: id,
              threadId,
              createdAt: row.created_at,
              totalTokens: um.total_tokens ?? null,
              inputTokens: um.input_tokens ?? null,
              outputTokens: um.output_tokens ?? null,
              cacheRead: um.input_token_details?.cache_read ?? null,
              cacheWrite: um.input_token_details?.cache_creation ?? null,
              reasoningTokens,
              model: typeof model === 'string' && model ? model : null,
              provider: null,
              latencyMs: null,
              statusCode: null,
              inputTokenSemantics: typeof um.input_tokens === 'number' ? 1 : null,
              inputCostUsd: null,
              outputCostUsd: null,
              cacheReadCostUsd: null,
              cacheWriteCostUsd: null,
              totalCostUsd: null,
              task: null,
            });
            usageRows++;
          }
        }
        deleteRow.run(row.rowid);
        const w = deleteOrphanWrites.run(threadId, '', row.checkpoint_id);
        prunedWrites += w.changes;
        prunedRows++;
      }
    });
    tx();
    // Backfill extracted usage into the global store (best-effort inside).
    writeUsageRows(usageToMigrate);
    // Recompress kept checkpoint(s): legacy rows were plain JSON text;
    // rewriting them as deflated BLOB shrinks the payload before VACUUM.
    for (const cid of keepIds) {
      const r = db
        .prepare('SELECT checkpoint FROM checkpoints WHERE thread_id=? AND checkpoint_id=?')
        .get(threadId, cid) as { checkpoint: unknown } | undefined;
      if (r && !Buffer.isBuffer(r.checkpoint)) {
        try {
          db.prepare('UPDATE checkpoints SET checkpoint=? WHERE thread_id=? AND checkpoint_id=?').run(
            encodeCheckpoint(decodeCheckpoint(r.checkpoint)),
            threadId,
            cid
          );
        } catch {
          /* leave as-is if a legacy row won't round-trip */
        }
      }
    }
    // Sweep all orphan writes (parent checkpoint gone).
    db.prepare(
      `DELETE FROM writes WHERE thread_id = ? AND checkpoint_id NOT IN (SELECT checkpoint_id FROM checkpoints WHERE thread_id = ?)`
    ).run(threadId, threadId);
    // Flush the WAL → main db so the write-ahead log doesn't accumulate
    // unbounded across many writes.
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* non-fatal */
    }
    const bytesAfter = (
      db.prepare('SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()').get() as {
        b: number;
      }
    ).b;
    return { threadId, totalRows: rows.length, prunedRows, prunedWrites, usageRows, bytesBefore, bytesAfter };
  } finally {
    db.close();
  }
}
