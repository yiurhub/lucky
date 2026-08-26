/** Persist a fresh checkpoint + sync the message archive + FTS index.
 *  Called on every turn after tools settle + at finalize — replaces
 *  LangGraph's per-node auto-checkpoint with one explicit snapshot.
 *  Best-effort: a failure is logged and swallowed so a checkpoint write
 *  never breaks the turn. */
import logger from '@/utils/logger.js';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { SESSIONS_DIR, encodeCheckpoint, dbPath } from './codec.js';
import { openDb } from './schema.js';
import { syncCheckpoint } from './fts.js';
import { pruneOldCheckpoints } from './prune.js';
import { externalizeStateMessages } from '@/services/session/blobs.js';
import { loadConfig } from '@/config/index.js';

const log = logger('checkpoint');

/** Write a fresh checkpoint row for a thread from a raw `channel_values` map:
 *  externalise oversized blobs, INSERT (replacing the lineage), prune old rows,
 *  and sync the message archive + FTS. */
export async function persistCheckpoint(
  threadId: string,
  channelValues: Record<string, unknown>,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  try {
    const dir = join(SESSIONS_DIR, threadId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    let cv = channelValues;
    const messages = (channelValues as any)?.messages;
    if (Array.isArray(messages) && messages.length > 0) {
      try {
        const threshold = loadConfig().compaction.blobExternalizeBytes;
        const ext = await externalizeStateMessages(threadId, messages, threshold);
        if (ext.changed) cv = { ...channelValues, messages: ext.messages };
      } catch {
        /* non-fatal — keep original messages */
      }
    }
    const checkpointId = `cp_${Date.now()}`;
    const blob = { id: checkpointId, parent_checkpoint_id: null, channel_values: cv };
    const db = openDb(threadId);
    try {
      db.prepare(
        `INSERT OR REPLACE INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata, created_at) VALUES (?, '', ?, NULL, ?, ?, unixepoch()*1000)`
      ).run(
        threadId,
        checkpointId,
        encodeCheckpoint(blob),
        JSON.stringify({ ...metadata, step: metadata.step ?? 0, source: metadata.source ?? 'loop' })
      );
    } finally {
      db.close();
    }
    try {
      pruneOldCheckpoints(threadId);
    } catch {
      /* non-fatal */
    }
    syncCheckpoint(threadId, blob);
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, 'persistCheckpoint failed');
  }
}

void dbPath;
