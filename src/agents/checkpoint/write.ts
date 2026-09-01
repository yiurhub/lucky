/** Persist a fresh checkpoint + sync the message archive + FTS index.
 *  Called on every turn after tools settle + at finalize — replaces
 *  LangGraph's per-node auto-checkpoint with one explicit snapshot.
 *  Best-effort: a failure is logged and swallowed so a checkpoint write
 *  never breaks the turn.
 *
 *  dsh-store gating: when the dsh host is up AND the session has a live dsh
 *  twin, the dsh session log is the transcript's source of truth (events.ts
 *  projects every message there) and this legacy checkpoint write is skipped;
 *  every other case — host down, twin missing (never turned / creation
 *  failed) — keeps the checkpoint authoritative so a dsh boot failure never
 *  bricks chat persistence. */
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { SESSIONS_DIR, encodeCheckpoint, dbPath } from './codec.js';
import { openDb } from './schema.js';
import { syncCheckpoint } from './fts.js';
import { pruneOldCheckpoints } from './prune.js';
import logger from '@/utils/logger.js';
import { externalizeStateMessages } from '@/services/session/blobs.js';
import { loadConfig } from '@/config/index.js';

const log = logger('checkpoint');

/** Whether the dsh session log owns this thread's transcript (host up + live twin). */
export async function dshOwnsTranscript(threadId: string): Promise<boolean> {
  try {
    const { isDshHostReady } = await import('@/dsh/host.js');
    if (!isDshHostReady()) return false;
    const { getDshSession } = await import('@/dsh/loop.js');
    return getDshSession(threadId) !== null;
  } catch {
    return false;
  }
}

/** Write a fresh checkpoint row for a thread from a raw `channel_values` map:
 *  externalise oversized blobs, INSERT (replacing the lineage), prune old rows,
 *  and sync the message archive + FTS. */
export async function persistCheckpoint(
  threadId: string,
  channelValues: Record<string, unknown>,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  if (await dshOwnsTranscript(threadId)) return;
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
