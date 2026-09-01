/** One-shot migrations for the per-thread checkpoint db, called from
 *  `bin/migrate.mjs` during quiet windows. Idempotent — safe to re-run. */
import { existsSync, unlinkSync, renameSync } from 'fs';
import { deflateSync, inflateSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { dbPath, decodeCheckpoint, encodeCheckpoint, extractMessageContentForFts } from './codec.js';
import { openDb } from './schema.js';
import logger from '@/utils/logger.js';
import { externalizeStateMessages } from '@/services/session/blobs.js';

const log = logger('checkpoint');

/** Force a full FTS5 rebuild via the special `'rebuild'` command. Used after
 *  dropping the trigram-tokenised index: rebuilds the shadow tables from
 *  scratch so the old trigram payloads (which `DROP TABLE` alone doesn't
 *  always purge in FTS5) actually go away. */
export function rebuildFts(threadId: string): void {
  if (!existsSync(dbPath(threadId))) return;
  const db = openDb(threadId);
  try {
    db.exec(`DELETE FROM messages_fts WHERE role = 'aimessagechunk'`);
    db.exec(`DELETE FROM messages_fts_trigram WHERE role = 'aimessagechunk'`);
    db.exec(`INSERT INTO messages_fts(messages_fts) VALUES('optimize')`);
    db.exec(`INSERT INTO messages_fts_trigram(messages_fts_trigram) VALUES('optimize')`);
  } catch {
    /* table missing */
  } finally {
    db.close();
  }
}

/** Older sessions may have been built with the `trigram` tokenizer
 *  (silent ≥3-char floor). Detect + rebuild to `unicode61` so no token
 *  is artificially dropped. Idempotent: sessions already on unicode61
 *  are skipped. */
export function migrateFtsTokenizer(threadId: string): boolean {
  if (!existsSync(dbPath(threadId))) return false;
  const db = openDb(threadId);
  try {
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='messages_fts'").get() as
      { sql: string } | undefined;
    const trigramSchema = schema && /tokenize\s*=\s*'trigram'/i.test(schema.sql);
    if (!trigramSchema) return false;
    db.exec(`DROP TABLE IF EXISTS messages_fts`);
    db.exec(`CREATE VIRTUAL TABLE messages_fts USING fts5(
        message_id UNINDEXED, thread_id UNINDEXED, role UNINDEXED, created_at UNINDEXED,
        content, tokenize = 'unicode61 remove_diacritics 1')`);
    return true;
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, 'FTS tokenizer migration failed');
    return false;
  } finally {
    db.close();
  }
}

/** Populate the CJK sidecar (`messages_fts_trigram`) for sessions written
 *  before the dual-table schema. Reads the permanent `messages` archive —
 *  which survives checkpoint pruning. Idempotent. */
export function backfillTrigramFts(threadId: string): number {
  if (!existsSync(dbPath(threadId))) return 0;
  const db = openDb(threadId);
  try {
    const triCount = (db.prepare('SELECT COUNT(*) AS n FROM messages_fts_trigram').get() as { n: number }).n;
    const msgCount = (db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n;
    if (triCount >= msgCount) return 0;
    const triInsert = db.prepare(
      'INSERT INTO messages_fts_trigram (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)'
    );
    const triExists = db.prepare('SELECT 1 FROM messages_fts_trigram WHERE message_id = ? LIMIT 1');
    const rows = db
      .prepare(
        `SELECT message_id, thread_id, role, message, created_at FROM messages
       WHERE role NOT IN ('system', 'systemmessage', 'aimessagechunk')`
      )
      .all() as Array<{
      message_id: string;
      thread_id: string;
      role: string;
      message: Buffer | string;
      created_at: number;
    }>;
    let added = 0;
    const tx = db.transaction(() => {
      for (const r of rows) {
        if (triExists.get(r.message_id)) continue;
        let raw: any;
        try {
          raw = JSON.parse(Buffer.isBuffer(r.message) ? inflateSync(r.message).toString('utf8') : String(r.message));
        } catch {
          continue;
        }
        const content = extractMessageContentForFts(raw);
        if (content) {
          triInsert.run(r.message_id, r.thread_id, r.role, r.created_at, content);
          added++;
        }
      }
    });
    tx();
    if (added) log.info({ threadId, added }, 'trigram FTS sidecar backfilled');
    return added;
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, 'trigram FTS backfill failed');
    return 0;
  } finally {
    db.close();
  }
}

/** Normalise + externalise every message in a legacy session, rewriting rows
 *  in place. Two passes — the permanent `messages` archive and each live
 *  checkpoint's channel_values.messages. Idempotent; safe before prune. */
export async function migrateExternalizeBlobs(
  threadId: string,
  threshold: number
): Promise<{ scanned: number; rewritten: number; externalised: number; bytesSaved: number }> {
  if (threshold <= 0 || !existsSync(dbPath(threadId)))
    {return { scanned: 0, rewritten: 0, externalised: 0, bytesSaved: 0 };}
  let scanned = 0;
  let rewritten = 0;
  let externalised = 0;
  let bytesSaved = 0;
  const db = openDb(threadId);
  try {
    const rows = db.prepare(`SELECT message_id, message FROM messages WHERE thread_id = ?`).all(threadId) as Array<{
      message_id: string;
      message: Buffer | string;
    }>;
    const updateMsg = db.prepare(`UPDATE messages SET message = ? WHERE message_id = ?`);
    for (const r of rows) {
      scanned++;
      let raw: any;
      try {
        raw = JSON.parse(Buffer.isBuffer(r.message) ? inflateSync(r.message).toString('utf8') : String(r.message));
      } catch {
        continue;
      }
      const ext = await externalizeStateMessages(threadId, [raw], threshold);
      if (!ext.changed) continue;
      const next = ext.messages[0];
      if (!next || next === raw) continue;
      updateMsg.run(deflateSync(Buffer.from(JSON.stringify(next), 'utf8')), r.message_id);
      rewritten++;
      bytesSaved += ext.bytesSaved;
      externalised += ext.externalized;
    }
    // Live checkpoint rows carry the same spread-form messages.
    const cps = db
      .prepare(`SELECT rowid, checkpoint FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL`)
      .all(threadId) as Array<{ rowid: number; checkpoint: Buffer | string }>;
    const updateCp = db.prepare(`UPDATE checkpoints SET checkpoint = ? WHERE rowid = ?`);
    for (const c of cps) {
      let cp: any;
      try {
        cp = decodeCheckpoint(c.checkpoint);
      } catch {
        continue;
      }
      const msgs = cp?.channel_values?.messages;
      if (!Array.isArray(msgs) || msgs.length === 0) continue;
      const ext = await externalizeStateMessages(threadId, msgs, threshold);
      if (!ext.changed) continue;
      const next = { ...cp, channel_values: { ...cp.channel_values, messages: ext.messages } };
      updateCp.run(encodeCheckpoint(next), c.rowid);
      rewritten++;
      bytesSaved += ext.bytesSaved;
      externalised += ext.externalized;
    }
  } finally {
    db.close();
  }
  return { scanned, rewritten, externalised, bytesSaved };
}

/** One-time page_size shrink: rebuild the db with `page_size = 2048` via
 *  `VACUUM INTO`, halving the unused tail of each page. Skipped silently
 *  when another process holds the db or page_size is already ≤ 2048. */
export function migratePageSize(threadId: string): boolean {
  if (!existsSync(dbPath(threadId))) return false;
  let cur: number;
  try {
    const probe = new Database(dbPath(threadId), { readonly: true });
    cur = Number(probe.pragma('page_size', { simple: true }));
    probe.close();
  } catch {
    return false;
  }
  if (cur <= 2048) return false;
  const src = dbPath(threadId);
  const dst = `${src}.new`;
  let db: Database.Database;
  try {
    db = new Database(src);
  } catch {
    return false;
  }
  try {
    try {
      unlinkSync(dst);
    } catch {
      /* absent */
    }
    db.pragma('journal_mode = DELETE');
    db.pragma('page_size = 2048');
    db.exec(`VACUUM INTO '${dst.replace(/\\/g, '/')}'`);
    db.close();
    try {
      unlinkSync(`${src  }-wal`);
    } catch {
      /* absent */
    }
    try {
      unlinkSync(`${src  }-shm`);
    } catch {
      /* absent */
    }
    unlinkSync(src);
    renameSync(dst, src);
    return true;
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, 'page_size migration skipped (db locked?)');
    try {
      db.close();
    } catch {
      /* already closed */
    }
    return false;
  }
}

/** Backfill FTS for every checkpoint of a thread. Idempotent — safe to re-run
 *  after schema migrations or after adopting the feature on existing data.
 *  Used by `bin/migrate.mjs`. */
export function reindexThreadFts(threadId: string): number {
  const fpath = dbPath(threadId);
  if (!existsSync(fpath)) return 0;
  const db = new Database(fpath, { readonly: true });
  try {
    const rows = db
      .prepare(`SELECT checkpoint FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL`)
      .all(threadId) as Array<{ checkpoint: Buffer | string }>;
    db.close();
    let synced = 0;
    for (const r of rows) {
      try {
        const cp = decodeCheckpoint(r.checkpoint);
        const { syncCheckpoint } = require('./fts.js');
        syncCheckpoint(threadId, cp);
        synced++;
      } catch {}
    }
    return synced;
  } catch {
    db.close();
    return 0;
  }
}
