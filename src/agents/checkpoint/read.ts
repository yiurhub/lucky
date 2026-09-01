/** Read-only access to the per-thread checkpoint db. Standalone — the
 *  loop never goes through the LangGraph graph; it pulls state directly
 *  from these helpers. */
import { existsSync } from 'fs';
import Database from 'better-sqlite3';
import { dbPath, decodeCheckpoint } from './codec.js';

/** Decode the latest checkpoint row for a thread into `{checkpoint, metadata,
 *  checkpoint_id}`. `checkpoint.channel_values` holds the full live state
 *  (messages incl. the system prompt, phase, errors, metadata). Returns
 *  undefined when the thread has no row yet (cold start). */
export function readLatestCheckpoint(
  threadId: string
): { checkpoint: any; metadata: any; checkpoint_id: string } | undefined {
  if (!existsSync(dbPath(threadId))) return undefined;
  const db = new Database(dbPath(threadId), { readonly: true });
  try {
    const row = db
      .prepare(
        'SELECT checkpoint_id, checkpoint, metadata FROM checkpoints WHERE thread_id=? ORDER BY created_at DESC LIMIT 1'
      )
      .get(threadId) as { checkpoint_id: string; checkpoint: Buffer | string; metadata: string } | undefined;
    if (!row) return undefined;
    return {
      checkpoint: decodeCheckpoint(row.checkpoint),
      metadata: JSON.parse(row.metadata),
      checkpoint_id: row.checkpoint_id,
    };
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

/** Decode every checkpoint row for a thread (newest-first). `pruneOldCheckpoints`
 *  keeps only `KEEP_RECENT_CHECKPOINTS` (1), so in practice this is a single
 *  entry — same lineage shape the graph exposed, since it pruned on every put. */
export function readCheckpointHistory(
  threadId: string,
  limit?: number
): Array<{ checkpoint: any; metadata: any; checkpoint_id: string }> {
  if (!existsSync(dbPath(threadId))) return [];
  const db = new Database(dbPath(threadId), { readonly: true });
  try {
    const rows = db
      .prepare(
        `SELECT checkpoint_id, checkpoint, metadata FROM checkpoints WHERE thread_id=? ORDER BY created_at DESC${limit ? ' LIMIT ?' : ''}`
      )
      .all(...(limit ? [threadId, limit] : [threadId])) as Array<{
      checkpoint_id: string;
      checkpoint: Buffer | string;
      metadata: string;
    }>;
    const out: Array<{ checkpoint: any; metadata: any; checkpoint_id: string }> = [];
    for (const r of rows) {
      try {
        out.push({
          checkpoint: decodeCheckpoint(r.checkpoint),
          metadata: JSON.parse(r.metadata),
          checkpoint_id: r.checkpoint_id,
        });
      } catch {
        /* skip corrupt */
      }
    }
    return out;
  } catch {
    return [];
  } finally {
    db.close();
  }
}
