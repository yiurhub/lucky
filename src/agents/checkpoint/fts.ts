/** FTS sync + cold-recall search. The message archive keeps every message
 *  in full (deduped by id, deflated, never pruned); FTS gets text-bearing
 *  ones for cold search. */
import { createHash } from 'crypto';
import { existsSync, mkdirSync, readdirSync } from 'fs';
import { join } from 'path';
import Database from 'better-sqlite3';
import { SESSIONS_DIR, encodeCheckpoint, extractMessageContentForFts } from './codec.js';
import { openDb } from './schema.js';
import logger from '@/utils/logger.js';

const log = logger('checkpoint');

/** Canonical short role names. Live messages already use these; serialised
 *  {lc:1} dicts carry the class name ("HumanMessage" → "humanmessage"), so map
 *  the long forms back to the short canonical ones for a consistent `role`
 *  column (FTS role-filter search keys off it). */
const ROLE_ALIAS: Record<string, string> = {
  humanmessage: 'human',
  aimessage: 'ai',
  toolmessage: 'tool',
  systemmessage: 'system',
};

/** Resolve a stable archive id for a message. Messages created without an
 *  explicit id (user HumanMessage, tool results) used to hit the `continue`
 *  guard below and be SKIPPED — so the `messages` archive held only AI rows
 *  and `/history` (which reads the archive) showed nothing else. Synthesize a
 *  STABLE id so repeated syncCheckpoint calls UPSERT the same row instead of
 *  stacking duplicates: `tool:<tool_call_id>` for tool rows (unique + stable),
 *  else `auto:<createdAt>:<content-hash>`. The synthetic id deliberately does
 *  NOT include `role` — role normalisation must never change an id and cause a
 *  duplicate. createdAt is stamped once at creation and survives the
 *  checkpoint round-trip, so the id is invariant across turns. */
export function archiveIdOf(m: any, role: string): string | undefined {
  const explicit = m?.kwargs?.id ?? m?.id;
  if (typeof explicit === 'string' && explicit) return explicit;
  if (role === 'tool') {
    const tcid = m?.kwargs?.tool_call_id ?? m?.tool_call_id;
    if (typeof tcid === 'string' && tcid) return `tool:${tcid}`;
  }
  const createdAt = m?.kwargs?.additional_kwargs?.createdAt ?? m?.additional_kwargs?.createdAt ?? 0;
  const content = extractMessageContentForFts(m) ?? '';
  if (!createdAt && !content) return undefined;
  return `auto:${createdAt}:${createHash('sha1').update(content).digest('hex').slice(0, 16)}`;
}

/** Normalise a message's role to the short canonical form syncCheckpoint writes
 *  to the archive `role` column (used by FTS role-filter search). */
export function messageRole(m: any): string {
  const rawRole = String(Array.isArray(m?.id) ? m.id[m.id.length - 1] : (m?.type ?? 'unknown')).toLowerCase();
  return ROLE_ALIAS[rawRole] ?? rawRole;
}

/** Resolve a message's archive id (role-aware) - the canonical key under which
 *  `syncCheckpoint` archived it. Shared by truncate/replace so they delete or
 *  update the exact archive row + FTS entry syncCheckpoint wrote, using the
 *  same id-derivation rules (explicit id, else `tool:<tcid>`, else synthetic). */
export function messageArchiveId(m: any): string | undefined {
  return archiveIdOf(m, messageRole(m));
}

/** Sync a checkpoint's messages into the permanent `messages` archive and the
 *  FTS index in one pass. Called on every put; best-effort, so a failure
 *  never blocks the run. */
export function syncCheckpoint(threadId: string, checkpointPayload: unknown): void {
  try {
    const cp: any = checkpointPayload;
    const rawMsgs = cp?.channel_values?.messages;
    const messages: any[] = Array.isArray(rawMsgs) ? rawMsgs : [];
    if (messages.length === 0) return;
    const dir = join(SESSIONS_DIR, threadId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const db = openDb(threadId);
    try {
      const ftsInsert = db.prepare(
        'INSERT INTO messages_fts (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)'
      );
      // CJK sidecar gets the same first-archive-only treatment as unicode61.
      const ftsInsertTri = db.prepare(
        'INSERT INTO messages_fts_trigram (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)'
      );
      // Index FTS only when a message is first archived. syncCheckpoint fires
      // on every put carrying the FULL message list (LangGraph rewrites all
      // channel_values each step); re-writing already-indexed rows piles FTS5
      // tombstones that the segment btree never reclaims until a VACUUM, so
      // _data grew with turn-count rather than message-count.
      const archiveExists = db.prepare('SELECT 1 FROM messages WHERE message_id = ? LIMIT 1');
      // UPSERT keeps rowid stable (order preserved) while letting a later,
      // fuller version of the same message id (e.g. usage stamped after a
      // stream) overwrite the earlier one.
      const archiveUpsert = db.prepare(
        `INSERT INTO messages (message_id, thread_id, role, message, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(message_id) DO UPDATE SET message=excluded.message, role=excluded.role, created_at=excluded.created_at`
      );
      // The system prompt is regenerated each turn — not a conversation turn,
      // so never archive or FTS-index it; the history view loads the current
      // prompt from the live checkpoint instead.
      const tx = db.transaction(() => {
        for (const m of messages) {
          // Role source differs by shape: live BaseMessage exposes `.type`
          // ("human"/"ai"/"tool"), a serialised {lc:1} dict carries the class
          // path in `id` (…/"HumanMessage"). Normalise to the short canonical
          // form so the `role` column (used by FTS role-filter search) is
          // consistent regardless of which shape syncCheckpoint received.
          const rawRole = String(Array.isArray(m?.id) ? m.id[m.id.length - 1] : (m?.type ?? 'unknown')).toLowerCase();
          const role = ROLE_ALIAS[rawRole] ?? rawRole;
          if (role === 'system') continue;
          const id = archiveIdOf(m, role);
          if (!id) continue;
          const createdAt = m?.kwargs?.additional_kwargs?.createdAt ?? m?.additional_kwargs?.createdAt ?? Date.now();
          const isNew = !archiveExists.get(id);
          // Archive every message, whatever its content shape (lossless).
          archiveUpsert.run(id, threadId, role, encodeCheckpoint(m), createdAt);
          // One FTS insert per id (first archive only). AIMessageChunk is
          // skipped regardless — streaming intermediates are superseded by
          // their parent AIMessage; archive keeps them, search finds the final.
          if (!isNew || role === 'aimessagechunk') continue;
          const content = extractMessageContentForFts(m);
          if (content) {
            ftsInsert.run(id, threadId, role, createdAt, content);
            ftsInsertTri.run(id, threadId, role, createdAt, content);
          }
        }
      });
      tx();
    } finally {
      db.close();
    }
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, 'checkpoint sync failed');
  }
}

export interface FtsHit {
  message_id: string;
  thread_id: string;
  role: string;
  created_at: number;
  snippet: string;
  rank: number;
}

/** FTS5 search for session_search. Filters by thread_id(s) + role + an
 *  optional created_at range. Returns snippet + ts + role + id. Caller
 *  feeds hits into the LLM for summarisation. */
export function searchFts(opts: {
  query?: string;
  threadIds?: string[];
  roles?: string[];
  since?: number;
  until?: number;
  limit?: number;
}): FtsHit[] {
  const { query, threadIds, roles, since, until, limit = 10 } = opts;
  const q = query?.trim() ?? '';
  // Tokenize + prefix-match: "what was the user" → "what"* AND "was"* AND "user"*
  const ftsQuery = q
    ? q
        .split(/\s+/)
        .filter(Boolean)
        .map((t) => {
          const safe = t.replace(/[^\p{L}\p{N}_]/gu, ' ').trim();
          return safe ? `"${safe}"*` : '';
        })
        .filter(Boolean)
        .join(' AND ')
    : '';
  const hasRange = (typeof since === 'number' && since > 0) || (typeof until === 'number' && until > 0);
  if (!ftsQuery && !hasRange) return [];

  const rangeClauses: string[] = [];
  const rangeParams: any[] = [];
  if (typeof since === 'number' && since > 0) {
    rangeClauses.push('created_at >= ?');
    rangeParams.push(since);
  }
  if (typeof until === 'number' && until > 0) {
    rangeClauses.push('created_at <= ?');
    rangeParams.push(until);
  }
  const rangeSql = rangeClauses.length ? `AND ${rangeClauses.join(' AND ')}` : '';

  // No threadIds → walk every session directory under ~/.lucky/sessions/.
  const sessionDirs =
    threadIds && threadIds.length > 0
      ? threadIds.map((t) => join(SESSIONS_DIR, t))
      : (() => {
          try {
            return readdirSync(SESSIONS_DIR, { withFileTypes: true })
              .filter((d) => d.isDirectory())
              .map((d) => join(SESSIONS_DIR, d.name));
          } catch {
            return [];
          }
        })();
  const dbPaths = sessionDirs.map((d) => join(d, 'checkpoints.db'));
  const hits: FtsHit[] = [];
  for (const dbPath of dbPaths) {
    if (!existsSync(dbPath)) continue;
    let db: Database.Database | null = null;
    try {
      db = new Database(dbPath, { readonly: true });
      const roleFilter = roles && roles.length > 0 ? `AND role IN (${roles.map(() => '?').join(',')})` : '';
      let rows: any[];
      if (ftsQuery) {
        // Text path queries BOTH indexes and merges by message_id:
        //  • unicode61: prefix-match on whitespace tokens (Latin / scripts with
        //    word boundaries); CJK collapses to one token and never matches.
        //  • trigram: substring match on the raw phrase (CJK). Quoted so FTS5
        //    treats it as a literal phrase; inner quotes doubled to escape.
        const triQuery = `"${q.replace(/"/g, '""')}"`;
        const sel = (tbl: string) =>
          `SELECT message_id, thread_id, role, created_at, snippet(${tbl}, 4, '...', '...', '...', 16) AS snippet, rank
           FROM ${tbl}
           WHERE ${tbl} MATCH ? ${roleFilter} ${rangeSql}
           ORDER BY rank ASC LIMIT ?`;
        let uniRows: any[] = [];
        let triRows: any[] = [];
        try {
          uniRows = db.prepare(sel('messages_fts')).all(ftsQuery, ...(roles ?? []), ...rangeParams, limit) as any[];
        } catch {
          /* unicode61 missing on cold dbs */
        }
        try {
          triRows = db
            .prepare(sel('messages_fts_trigram'))
            .all(triQuery, ...(roles ?? []), ...rangeParams, limit) as any[];
        } catch {
          /* trigram sidecar missing on cold dbs */
        }
        const byId = new Map<string, any>();
        for (const r of [...uniRows, ...triRows]) {
          const ex = byId.get(r.message_id);
          if (!ex || r.rank < ex.rank) byId.set(r.message_id, r);
        }
        rows = [...byId.values()];
      } else {
        // Time-only path (no text): return the newest messages in the range.
        rows = db
          .prepare(
            `SELECT message_id, thread_id, role, created_at, substr(content, 1, 200) AS snippet, 0 AS rank
           FROM messages_fts
           WHERE 1=1 ${roleFilter} ${rangeSql}
           ORDER BY created_at DESC LIMIT ?`
          )
          .all(...(roles ?? []), ...rangeParams, limit) as any[];
      }
      for (const r of rows) hits.push(r);
    } catch {
      // FTS table may not exist on cold sessions — skip silently.
    } finally {
      db?.close();
    }
  }
  // Text path merges two indexes per db — rank-sort so the most relevant
  // surface first; time-only path stays newest-first across dbs.
  if (ftsQuery) hits.sort((a, b) => a.rank - b.rank);
  else hits.sort((a, b) => b.created_at - a.created_at);
  return hits.slice(0, limit);
}
