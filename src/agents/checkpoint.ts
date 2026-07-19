import { MemorySaver } from "@langchain/langgraph";
import type { RunnableConfig } from "@langchain/core/runnables";
import Database from "better-sqlite3";
import { join } from "path";
import { existsSync, mkdirSync, unlinkSync, renameSync, readdirSync } from "fs";
import { deflateSync, inflateSync } from "node:zlib";
import logger from "@/utils/logger.js";
import { getLuckyDir, loadConfig } from "@/config/index.js";
import { externalizeStateMessages, inflateMessages } from "@/services/blobs.js";

const SESSIONS_DIR = join(getLuckyDir(), "sessions");

function dbPath(threadId: string) { return join(SESSIONS_DIR, threadId, "checkpoints.db"); }
const log = logger("checkpoint");

/** Checkpoint payloads live zlib-deflated in the `checkpoint` column —
 *  compression is an internal storage detail; the column name and its
 *  LangGraph semantics are unchanged. Legacy rows written as plain JSON text
 *  still decode (a Buffer is inflated, a string is parsed as-is), so reads are
 *  backward-compatible with no migration required. */
function encodeCheckpoint(obj: unknown): Buffer {
  return deflateSync(Buffer.from(JSON.stringify(obj), "utf8"), { level: 9 });
}
export function decodeCheckpoint(v: unknown): any {
  if (v == null) return undefined;
  return JSON.parse(Buffer.isBuffer(v) ? inflateSync(v).toString("utf8") : String(v));
}

function openDb(threadId: string): Database.Database {
  const dir = join(SESSIONS_DIR, threadId);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const db = new Database(dbPath(threadId));
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(`CREATE TABLE IF NOT EXISTS checkpoints (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    parent_checkpoint_id TEXT,
    checkpoint TEXT NOT NULL,
    metadata TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS writes (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    channel TEXT NOT NULL,
    value TEXT,
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
  )`);
  // Per-message usage log — pruneOldCheckpoints copies each assistant
  // message's usage_metadata here before deleting old checkpoints, so
  // cumulative usage survives the prune. message_id is the dedup key.
  db.exec(`CREATE TABLE IF NOT EXISTS usage_log (
    message_id TEXT NOT NULL PRIMARY KEY,
    thread_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    total_tokens INTEGER,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read INTEGER,
    cache_write INTEGER
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS usage_log_thread_ts ON usage_log(thread_id, created_at)`);
  // Session Archive FTS5 — verbatim transcript search for cold recall.
  // Synced on every checkpoint put alongside the message archive; pruned
  // checkpoints leave their messages here so cold recall still finds them.
  // Tokenizer matches Hermes: SQLite FTS5 default `unicode61` with
  // diacritics stripped. No artificial length threshold (unlike `trigram`,
  // which silently drops tokens shorter than 3 chars).
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    message_id UNINDEXED,
    thread_id UNINDEXED,
    role UNINDEXED,
    created_at UNINDEXED,
    content,
    tokenize = 'unicode61 remove_diacritics 1'
  )`);
  // CJK sidecar of the table above. `unicode61` splits on whitespace, so a
  // CJK sentence (no inter-word spaces) becomes one giant token and never
  // matches a substring query. `trigram` indexes 3-char substrings and so
  // finds CJK; kept as a separate table rather than replacing unicode61
  // because trigram's ≥3-char floor would silently drop short Latin tokens
  // that unicode61 keeps. searchFts queries both and merges by message_id.
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts_trigram USING fts5(
    message_id UNINDEXED,
    thread_id UNINDEXED,
    role UNINDEXED,
    created_at UNINDEXED,
    content,
    tokenize = 'trigram'
  )`);
  // Complete message archive — every message stored once by id, deflated,
  // never pruned: the permanent transcript that survives compaction and
  // checkpoint pruning. rowid preserves first-seen (transcript) order.
  db.exec(`CREATE TABLE IF NOT EXISTS messages (
    message_id TEXT NOT NULL PRIMARY KEY,
    thread_id TEXT NOT NULL,
    role TEXT,
    message BLOB NOT NULL,
    created_at INTEGER
  )`);
  return db;
}

class SessionStore {
  private db: Database.Database;

  constructor(readonly threadId: string) {
    this.db = openDb(threadId);
  }

  async put(checkpoint: any, metadata: any, config?: RunnableConfig): Promise<any> {
    const { thread_id = this.threadId, checkpoint_ns = "" } = config?.configurable ?? {};
    const cp = checkpoint.checkpoint ?? checkpoint;
    const cid = cp.id ?? cp.checkpoint_id ?? crypto.randomUUID();
    const parent = cp.parent_checkpoint_id ?? null;
    // Externalise image data URLs BEFORE writing — vision chats were
    // stacking ~3 MB of base64 per turn in `channel_values.messages`,
    // producing 30-50 MB checkpoints after 10-15 rounds. externalize is
    // idempotent and best-effort: a failure leaves the original payload
    // intact (no data loss), so we swallow errors and proceed.
    //
    // Build a SQLite-only payload with the externalised messages array;
    // do NOT mutate the caller's checkpoint — the same reference flows
    // into `super.put()` (MemorySaver) and the LLM must see inflated
    // data URLs on the next turn. Returning the payload lets the caller
    // also feed it to the message archive (syncCheckpoint) so the
    // `messages` table doesn't stack full base64 row after row.
    let payload: any = checkpoint;
    try {
      const messages = cp?.channel_values?.messages;
      if (Array.isArray(messages) && messages.length > 0) {
        const threshold = loadConfig().compaction.blobExternalizeBytes;
        const ext = await externalizeStateMessages(thread_id, messages, threshold);
        if (ext.changed) {
          const cv = { ...cp.channel_values, messages: ext.messages };
          payload = cp === checkpoint
            ? { ...checkpoint, channel_values: cv }
            : { ...checkpoint, checkpoint: { ...cp, channel_values: cv } };
        }
      }
    } catch { /* non-fatal — checkpoint stays with original messages */ }
    this.db.prepare(
      `INSERT OR REPLACE INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, unixepoch()*1000)`,
    ).run(thread_id, checkpoint_ns, cid, parent, encodeCheckpoint(payload), JSON.stringify(metadata));
    // Drop intermediate checkpoints left over from LangGraph's per-node
    // writes (after each tool call / model response). Linear chat never
    // walks back to them — `getTuple` reads the latest — so keeping the
    // whole chain around just lets 3 MB base64 blobs stack during a
    // heavy-tool turn. The full state lives in the archive + is
    // externalised by `bin/migrate.mjs` if/when the user wants.
    try { pruneOldCheckpoints(thread_id); } catch { /* non-fatal */ }
    return payload;
  }

  putWrites(writes: Array<[string, unknown]>, taskId: string, config?: RunnableConfig): void {
    const { thread_id = this.threadId, checkpoint_ns = "" } = config?.configurable ?? {};
    const cid = config?.configurable?.checkpoint_id ?? "pending";
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let idx = 0; idx < writes.length; idx++) {
      const [channel, value] = writes[idx];
      stmt.run(thread_id, checkpoint_ns, cid, taskId, idx, channel, JSON.stringify(value));
    }
  }

  getTuple(thread_id: string, checkpoint_ns = "", checkpoint_id?: string): any {
    const row = checkpoint_id
      ? this.db.prepare("SELECT * FROM checkpoints WHERE thread_id=? AND checkpoint_ns=? AND checkpoint_id=? ORDER BY created_at DESC LIMIT 1").get(thread_id, checkpoint_ns, checkpoint_id)
      : this.db.prepare("SELECT * FROM checkpoints WHERE thread_id=? AND checkpoint_ns=? ORDER BY created_at DESC LIMIT 1").get(thread_id, checkpoint_ns);
    if (!row) {
      // Specific id requested but pruned away — fall back to the latest
      // row so the caller still recovers the live state. Cold-start reads
      // (no checkpoint_id) already go through the most-recent branch above,
      // so this only fires when LangGraph walks a parent that prune deleted.
      if (checkpoint_id) {
        const latest = this.db.prepare("SELECT * FROM checkpoints WHERE thread_id=? AND checkpoint_ns=? ORDER BY created_at DESC LIMIT 1").get(thread_id, checkpoint_ns);
        if (!latest) return undefined;
        try {
          const cp = decodeCheckpoint((latest as any).checkpoint);
          return { checkpoint: this.inflate(cp), metadata: JSON.parse((latest as any).metadata) };
        } catch { return undefined; }
      }
      return undefined;
    }
    try {
      const cp = decodeCheckpoint((row as any).checkpoint);
      return { checkpoint: this.inflate(cp), metadata: JSON.parse((row as any).metadata) };
    } catch {
      return undefined;
    }
  }

  /** Inverse of the externalise-on-put step: re-inflate BlobRef strings in
   *  `channel_values.messages` back to data URLs so the LLM provider receives
   *  real image bytes for vision. Sync IO (one readFileSync per blob per
   *  cold load) — after this returns, MemorySaver caches the inflated state,
   *  so subsequent hot-path reads skip the disk entirely. Also filters
   *  malformed `{}` entries — the read-path seal for MESSAGE_COERCION_FAILURE
   *  so a checkpoint with corrupt RemoveMessage sentinels self-heals on
   *  cold load.
   *
   *  `inflateMessages` is async (blob I/O), but `inflate` is called
   *  synchronously from `getTuple`. Prior version assigned the raw Promise
   *  to `channel_values.messages` — the {} filter never ran and LangGraph's
   *  `coerceMessageLikeToMessage` choked on the unfiltered entries with
   *  MESSAGE_COERCION_FAILURE. Fix: apply the synchronous {} seal inline
   *  (matching Hermes `isInflatableMessage` + `inflateMessages` in blobs.ts)
   *  and defer the async blob inflation to a fire-and-forget that patches
   *  the cached checkpoint object in place once the I/O completes. The
   *  synchronous seal is the critical path; blobRef inflation is best-effort
   *  (vision degrades but chat works without it). */
  private inflate(cp: any): any {
    const messages = cp?.channel_values?.messages;
    if (!Array.isArray(messages)) {
      if (cp?.channel_values) cp.channel_values.messages = [];
      return cp;
    }
    if (messages.length === 0) return cp;
    // Synchronous {} seal — port of Hermes isInflatableMessage (blobs.ts:162).
    // Runs BEFORE the async inflation so the critical filter always completes.
    const sealed = messages.filter((m: any) =>
      m && typeof m === "object" && (m.type || m._getType || m.kwargs || m.content || m.lc || m.tool_calls),
    );
    if (sealed.length !== messages.length) cp.channel_values.messages = sealed;
    // Fire-and-forget async blob inflation. The `cp` object is passed by
    // reference to MemorySaver — once inflation completes, the hot cache
    // sees the inflated data URLs on subsequent reads.
    try {
      void inflateMessages(this.threadId, cp.channel_values.messages).then(
        (inflated) => { cp.channel_values.messages = inflated; },
      ).catch(() => {});
    } catch { /* non-fatal — BlobRef strings stay, vision degrades */ }
    return cp;
  }

  deleteThread(): void {
    this.db.prepare("DELETE FROM checkpoints WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM writes WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM usage_log WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM messages WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM messages_fts WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM messages_fts_trigram WHERE thread_id=?").run(this.threadId);
  }

  close(): void {
    this.db.close();
  }
}

/**
 * SqliteSaver — extends MemorySaver (hot cache) + SQLite (cold storage).
 * MemorySaver handles the in-memory hot path; SQLite provides cold-storage fallback
 * on process restart. Writes are mirrored to SQLite for durability.
 */
export class SqliteSaver extends MemorySaver {
  private stores = new Map<string, SessionStore>();

  private store(config: RunnableConfig): SessionStore {
    const tid = (config.configurable?.thread_id as string) || "default";
    let s = this.stores.get(tid);
    if (!s) { s = new SessionStore(tid); this.stores.set(tid, s); }
    return s;
  }

  async put(config: RunnableConfig, checkpoint: any, metadata: any): Promise<RunnableConfig> {
    // store.put returns the externalised payload — pass that to the archive
    // so the `messages` table doesn't stack full base64 row after row.
    // MemorySaver (super.put) still receives the original, inflated checkpoint
    // so the LLM sees real data URLs on the next turn.
    const payload = await this.store(config).put(checkpoint, metadata, config);
    // Mirror messages into the archive + FTS index (best-effort).
    const tid = (config.configurable?.thread_id as string) || this.store(config).threadId;
    syncCheckpoint(tid, payload);
    return super.put(config, checkpoint, metadata);
  }

  async putWrites(config: RunnableConfig, writes: Array<[string, unknown]>, taskId: string): Promise<void> {
    try { this.store(config).putWrites(writes, taskId, config); } catch {}
    return super.putWrites(config, writes, taskId);
  }

  async getTuple(config: RunnableConfig): Promise<any> {
    const mem = await super.getTuple(config);
    if (mem) return mem;

    const tid = (config.configurable?.thread_id as string) || "";
    if (!tid) return undefined;

    const stored = this.store(config).getTuple(
      tid,
      (config.configurable?.checkpoint_ns as string) || "",
      config.configurable?.checkpoint_id as string | undefined,
    );
    if (!stored) return undefined;

    // Hydrate into MemorySaver for subsequent hot-cache hits
    await super.put(config, stored.checkpoint, stored.metadata);
    return super.getTuple(config);
  }

  async deleteThread(threadId: string): Promise<void> {
    await super.deleteThread(threadId);
    let s = this.stores.get(threadId);
    if (!s) {
      // No cached store → no SQL DELETE has ever run for this thread.
      // Build the store so resetSession actually wipes the on-disk
      // checkpoints/writes/messages/messages_fts rows, even when the
      // session was last touched by a now-defunct serve process or
      // was deleted out from under a live handle.
      s = new SessionStore(threadId);
      this.stores.set(threadId, s);
    }
    s.deleteThread();
    s.close();
    this.stores.delete(threadId);
  }

  get stats() {
    return { sessions: this.stores.size };
  }
}

let _instance: SqliteSaver | null = null;

export function createCheckpointer(): SqliteSaver {
  if (!_instance) _instance = new SqliteSaver();
  return _instance;
}

export function getCheckpointer(): SqliteSaver {
  return _instance ?? createCheckpointer();
}

// ── Pruning & vacuum ─────────────────────────────────────────────────────

/** How many recent checkpoints keep their full payload; older ones are deleted
 *  once their per-message usage is copied into `usage_log`. Why 1: chat sessions
 *  are linear (no branch/replay), and the latest checkpoint already holds the
 *  full post-compaction context — older rows are near-duplicate snapshots
 *  (LangGraph rewrites all channel_values every put), so keeping them just
 *  restacks the same state. Cumulative usage survives in `usage_log`. */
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

/** For each checkpoint outside the kept window: extract per-message usage into
 *  `usage_log`, then DELETE the row (+ VACUUM to reclaim pages). Usage is read
 *  from the LangChain-standard `usage_metadata` — never provider-guessed. DELETE
 *  (not NULL) because `checkpoint` is NOT NULL. The latest checkpoint is kept so
 *  cold-start reads still find live state; the parent chain breaks at the
 *  deletion boundary, fine since chat sessions always resume from the head. */
export function pruneOldCheckpoints(threadId: string, keepRecent = KEEP_RECENT_CHECKPOINTS): PruneResult {
  const db = openDb(threadId);
  try {
    const bytesBefore = (db.prepare("SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()").get() as { b: number }).b;
    const rows = db.prepare(
      `SELECT rowid, checkpoint_id, checkpoint, created_at FROM checkpoints
       WHERE thread_id = ? AND checkpoint IS NOT NULL
       ORDER BY created_at ASC`,
    ).all(threadId) as Array<{ rowid: number; checkpoint_id: string; checkpoint: Buffer | string; created_at: number }>;

    const keepIds = new Set(
      (db.prepare(
        `SELECT checkpoint_id FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL
         ORDER BY created_at DESC LIMIT ?`,
      ).all(threadId, keepRecent) as Array<{ checkpoint_id: string }>).map((r) => r.checkpoint_id),
    );

    const insertUsage = db.prepare(
      `INSERT OR IGNORE INTO usage_log (message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const deleteRow = db.prepare(`DELETE FROM checkpoints WHERE rowid = ?`);
    // Orphan writes: rows whose parent checkpoint was just deleted. Without
    // this the writes table grows unbounded with stale pending writes.
    const deleteOrphanWrites = db.prepare(
      `DELETE FROM writes WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`,
    );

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
        try { cp = decodeCheckpoint(row.checkpoint); } catch { cp = null; }
        if (cp) {
          const rawMsgs = cp?.channel_values?.messages;
          const messages: any[] = Array.isArray(rawMsgs) ? rawMsgs : [];
          for (const m of messages) {
            const um = m?.usage_metadata ?? m?.kwargs?.usage_metadata;
            if (!um) continue;
            const id = m?.kwargs?.id ?? m?.kwargs?.additional_kwargs?.id;
            if (typeof id !== "string" || !id) continue;
            const result = insertUsage.run(
              id,
              threadId,
              row.created_at,
              um.total_tokens ?? null,
              um.input_tokens ?? null,
              um.output_tokens ?? null,
              um.input_token_details?.cache_read ?? null,
              um.input_token_details?.cache_creation ?? null,
            );
            if (result.changes > 0) usageRows++;
          }
        }
        deleteRow.run(row.rowid);
        const w = deleteOrphanWrites.run(threadId, "", row.checkpoint_id);
        prunedWrites += w.changes;
        prunedRows++;
      }
    });
    tx();
    // Recompress kept checkpoint(s): legacy rows were plain JSON text;
    // rewriting them as deflated BLOB shrinks the payload before VACUUM.
    for (const cid of keepIds) {
      const r = db.prepare("SELECT checkpoint FROM checkpoints WHERE thread_id=? AND checkpoint_id=?").get(threadId, cid) as { checkpoint: unknown } | undefined;
      if (r && !Buffer.isBuffer(r.checkpoint)) {
        try {
          db.prepare("UPDATE checkpoints SET checkpoint=? WHERE thread_id=? AND checkpoint_id=?")
            .run(encodeCheckpoint(decodeCheckpoint(r.checkpoint)), threadId, cid);
        } catch { /* leave as-is if a legacy row won't round-trip */ }
      }
    }
    // Sweep all orphan writes (parent checkpoint gone) — covers rows that
    // survived earlier prunes whose `deleteOrphanWrites` only cleaned up
    // orphans of the checkpoints just deleted in this run.
    db.prepare(`DELETE FROM writes WHERE thread_id = ? AND checkpoint_id NOT IN (SELECT checkpoint_id FROM checkpoints WHERE thread_id = ?)`).run(threadId, threadId);
    // Flush the WAL → main db so the write-ahead log doesn't accumulate
    // unbounded across many writes (was leaving 30 MB+ WALs on heavy-tool
    // sessions). wal_checkpoint(TRUNCATE) is cheap (no file rewrite) — it
    // only moves WAL pages to the main db.
    try { db.pragma("wal_checkpoint(TRUNCATE)"); } catch { /* non-fatal */ }
    // No VACUUM here — VACUUM takes an exclusive lock and would block the
    // live SessionStore's writes (cascading into API 503s under load). The
    // user runs VACUUM via `bin/migrate.mjs` during a quiet window.
    void VACUUM_MIN_FREE_BYTES;
    const bytesAfter = (db.prepare("SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()").get() as { b: number }).b;
    return { threadId, totalRows: rows.length, prunedRows, prunedWrites, usageRows, bytesBefore, bytesAfter };
  } finally {
    db.close();
  }
}

// ── Message archive + FTS sync (complete transcript + cold recall) ──────

/** Sync a checkpoint's messages into the permanent `messages` archive and the
 *  FTS index in one pass. The archive keeps every message in full (deduped by
 *  id, deflated, never pruned); FTS gets text-bearing ones for cold search.
 *  Called on every put; best-effort, so a failure never blocks the run. */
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
        "INSERT INTO messages_fts (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)",
      );
      // CJK sidecar gets the same first-archive-only treatment as unicode61.
      const ftsInsertTri = db.prepare(
        "INSERT INTO messages_fts_trigram (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)",
      );
      // Index FTS only when a message is first archived. syncCheckpoint fires
      // on every put carrying the FULL message list (LangGraph rewrites all
      // channel_values each step); re-writing already-indexed rows piles FTS5
      // tombstones that the segment btree never reclaims until a VACUUM, so
      // _data grew with turn-count rather than message-count.
      const archiveExists = db.prepare("SELECT 1 FROM messages WHERE message_id = ? LIMIT 1");
      // UPSERT keeps rowid stable (order preserved) while letting a later,
      // fuller version of the same message id (e.g. usage stamped after a
      // stream) overwrite the earlier one.
      const archiveUpsert = db.prepare(
        `INSERT INTO messages (message_id, thread_id, role, message, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(message_id) DO UPDATE SET message=excluded.message, role=excluded.role, created_at=excluded.created_at`,
      );
      // The system prompt is regenerated each turn — not a conversation turn,
      // so never archive or FTS-index it; the history view loads the current
      // prompt from the live checkpoint instead.
      const tx = db.transaction(() => {
        for (const m of messages) {
          const id = m?.kwargs?.id ?? m?.id;
          if (typeof id !== "string" || !id) continue;
          const role = String(Array.isArray(m?.id) ? m.id[m.id.length - 1] : (m?.type ?? "unknown")).toLowerCase();
          if (role === "system" || role === "systemmessage") continue;
          const createdAt = m?.kwargs?.additional_kwargs?.createdAt
            ?? m?.additional_kwargs?.createdAt
            ?? Date.now();
          const isNew = !archiveExists.get(id);
          // Archive every message, whatever its content shape (lossless).
          archiveUpsert.run(id, threadId, role, encodeCheckpoint(m), createdAt);
          // One FTS insert per id (first archive only). AIMessageChunk is
          // skipped regardless — streaming intermediates are superseded by
          // their parent AIMessage; archive keeps them, search finds the final.
          if (!isNew || role === "aimessagechunk") continue;
          const content = extractMessageContentForFts(m);
          if (content) {
            ftsInsert.run(id, threadId, role, createdAt, content);
            ftsInsertTri.run(id, threadId, role, createdAt, content);
          }
        }
      });
      tx();
    } finally { db.close(); }
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, "checkpoint sync failed");
  }
}

/** Strip LangChain content shapes (string | array | array of
 *  blocks) to plain text for FTS indexing. Inlined to avoid the
 *  cross-module dep on sessions.ts which would cause a cycle
 *  (sessions.ts → checkpoint.ts → sessions.ts). */
function extractMessageContentForFts(m: any): string {
  const c = m?.kwargs?.content ?? m?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c.map((p: any) => {
      if (typeof p === "string") return p;
      if (p?.type === "text") return p.text ?? "";
      return "";
    }).join("");
  }
  return "";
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
  /** Inclusive lower bound on created_at (ms epoch). */
  since?: number;
  /** Inclusive upper bound on created_at (ms epoch). */
  until?: number;
  limit?: number;
}): FtsHit[] {
  const { query, threadIds, roles, since, until, limit = 10 } = opts;
  const q = query?.trim() ?? "";
  // Tokenize + prefix-match: "what was the user" → "what"* AND "was"* AND "user"*
  // Callers typically type fragments, not full phrases — prefix-match
  // each token so a partial word still finds the full thought.
  const ftsQuery = q ? q.split(/\s+/).filter(Boolean).map((t) => {
    const safe = t.replace(/[^\p{L}\p{N}_]/gu, " ").trim();
    return safe ? `"${safe}"*` : "";
  }).filter(Boolean).join(" AND ") : "";
  const hasRange = (typeof since === "number" && since > 0) || (typeof until === "number" && until > 0);
  // No text and no time bound → nothing to look for.
  if (!ftsQuery && !hasRange) return [];

  // created_at is an UNINDEXED stored column on messages_fts, so a plain
  // comparison filters it without touching the FTS index. Used both to
  // narrow a text search and to drive the time-only path below.
  const rangeClauses: string[] = [];
  const rangeParams: any[] = [];
  if (typeof since === "number" && since > 0) { rangeClauses.push("created_at >= ?"); rangeParams.push(since); }
  if (typeof until === "number" && until > 0) { rangeClauses.push("created_at <= ?"); rangeParams.push(until); }
  const rangeSql = rangeClauses.length ? `AND ${rangeClauses.join(" AND ")}` : "";

  // No threadIds → walk every session directory under ~/.lucky/sessions/.
  // Hermes design: session_search is a verbatim transcript lookup; defaulting
  // to a single hard-coded "main" session silently hides hits from every
  // other session. The caller can still pin a specific session list when
  // they want a scoped search.
  const sessionDirs = (threadIds && threadIds.length > 0)
    ? threadIds.map((t) => join(SESSIONS_DIR, t))
    : (() => {
        try { return readdirSync(SESSIONS_DIR, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => join(SESSIONS_DIR, d.name)); }
        catch { return []; }
      })();
  const dbPaths = sessionDirs.map((d) => join(d, "checkpoints.db"));
  const hits: FtsHit[] = [];
  for (const dbPath of dbPaths) {
    if (!existsSync(dbPath)) continue;
    let db: Database.Database | null = null;
    try {
      db = new Database(dbPath, { readonly: true });
      const roleFilter = roles && roles.length > 0 ? `AND role IN (${roles.map(() => "?").join(",")})` : "";
      let rows: any[];
      if (ftsQuery) {
        // Text path queries BOTH indexes and merges by message_id:
        //  • unicode61: prefix-match on whitespace tokens (Latin / scripts with
        //    word boundaries); CJK collapses to one token and never matches.
        //  • trigram: substring match on the raw phrase (CJK). Quoted so FTS5
        //    treats it as a literal phrase; inner quotes doubled to escape.
        // Each query is independently guarded — a cold db whose sidecar table
        // doesn't exist yet degrades to unicode61-only instead of failing all.
        const triQuery = `"${q.replace(/"/g, '""')}"`;
        const sel = (tbl: string) =>
          `SELECT message_id, thread_id, role, created_at, snippet(${tbl}, 4, '...', '...', '...', 16) AS snippet, rank
           FROM ${tbl}
           WHERE ${tbl} MATCH ? ${roleFilter} ${rangeSql}
           ORDER BY rank ASC LIMIT ?`;
        let uniRows: any[] = [];
        let triRows: any[] = [];
        try { uniRows = db.prepare(sel("messages_fts")).all(ftsQuery, ...(roles ?? []), ...rangeParams, limit) as any[]; } catch { /* unicode61 missing on cold dbs */ }
        try { triRows = db.prepare(sel("messages_fts_trigram")).all(triQuery, ...(roles ?? []), ...rangeParams, limit) as any[]; } catch { /* trigram sidecar missing on cold dbs */ }
        // Merge by message_id, keeping the better (lower) rank of the two.
        const byId = new Map<string, any>();
        for (const r of [...uniRows, ...triRows]) {
          const ex = byId.get(r.message_id);
          if (!ex || r.rank < ex.rank) byId.set(r.message_id, r);
        }
        rows = [...byId.values()];
      } else {
        // Time-only path (no text): the user asked "what did I do on X" —
        // return the newest messages in the range. No MATCH, so snippet()
        // is unavailable; substr bounds the raw content instead.
        rows = db.prepare(
          `SELECT message_id, thread_id, role, created_at, substr(content, 1, 200) AS snippet, 0 AS rank
           FROM messages_fts
           WHERE 1=1 ${roleFilter} ${rangeSql}
           ORDER BY created_at DESC LIMIT ?`,
        ).all(...(roles ?? []), ...rangeParams, limit) as any[];
      }
      for (const r of rows) hits.push(r);
    } catch {
      // FTS table may not exist on cold sessions — skip silently.
    } finally { db?.close(); }
  }
  // Text path merges two indexes per db — rank-sort so the most relevant
  // surface first; time-only path stays newest-first across dbs.
  if (ftsQuery) hits.sort((a, b) => a.rank - b.rank);
  else hits.sort((a, b) => b.created_at - a.created_at);
  return hits.slice(0, limit);
}

// ── Automated maintenance (prune + compress + vacuum, on a schedule) ─────

/** How much freed space (bytes) justifies a VACUUM. VACUUM rewrites the whole
 *  file, so we only pay it once dead pages exceed this — keeps background
 *  sweeps a couple of cheap reads when a session is already compact. */
const VACUUM_MIN_FREE_BYTES = 100_000;

/** Force a full FTS5 rebuild via the special `'rebuild'` command. Used after
 *  dropping the trigram-tokenised index: rebuilds the shadow tables from
 *  scratch so the old trigram payloads (which `DROP TABLE` alone doesn't
 *  always purge in FTS5) actually go away. */
export function rebuildFts(threadId: string): void {
  if (!existsSync(dbPath(threadId))) return;
  const db = openDb(threadId);
  try {
    // Drop streaming-intermediate rows that the new sync logic skips, so the
    // index doesn't carry dead entries from older checkpoint writes.
    db.exec(`DELETE FROM messages_fts WHERE role = 'aimessagechunk'`);
    db.exec(`DELETE FROM messages_fts_trigram WHERE role = 'aimessagechunk'`);
    // FTS5 optimize — merges segments and reclaims shadow-table pages.
    db.exec(`INSERT INTO messages_fts(messages_fts) VALUES('optimize')`);
    db.exec(`INSERT INTO messages_fts_trigram(messages_fts_trigram) VALUES('optimize')`);
  } catch { /* table missing */ } finally { db.close(); }
}

/** Older sessions may have been built with the `trigram` tokenizer
 *  (silent ≥3-char floor). Detect + rebuild to `unicode61` so no token
 *  is artificially dropped. Idempotent: sessions already on unicode61
 *  are skipped. Only touches the primary index — the trigram CJK sidecar
 *  is a separate table left intact. */
export function migrateFtsTokenizer(threadId: string): boolean {
  if (!existsSync(dbPath(threadId))) return false;
  const db = openDb(threadId);
  try {
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='messages_fts'").get() as { sql: string } | undefined;
    const trigramSchema = schema && /tokenize\s*=\s*'trigram'/i.test(schema.sql);
    if (!trigramSchema) return false;
    db.exec(`DROP TABLE IF EXISTS messages_fts`);
    db.exec(`CREATE VIRTUAL TABLE messages_fts USING fts5(
        message_id UNINDEXED, thread_id UNINDEXED, role UNINDEXED, created_at UNINDEXED,
        content, tokenize = 'unicode61 remove_diacritics 1')`);
    return true;
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, "FTS tokenizer migration failed");
    return false;
  } finally { db.close(); }
}

/** Populate the CJK sidecar (`messages_fts_trigram`) for sessions written
 *  before the dual-table schema. Reads the permanent `messages` archive —
 *  which survives checkpoint pruning, so this covers messages reindex-from-
 *  checkpoints misses — and inserts any id the trigram index lacks. Skips the
 *  same roles the live insert path skips (system / streaming intermediates).
 *  Idempotent: only touches ids not already present. */
export function backfillTrigramFts(threadId: string): number {
  if (!existsSync(dbPath(threadId))) return 0;
  const db = openDb(threadId);
  try {
    const triCount = (db.prepare("SELECT COUNT(*) AS n FROM messages_fts_trigram").get() as { n: number }).n;
    const msgCount = (db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n;
    if (triCount >= msgCount) return 0;
    const triInsert = db.prepare(
      "INSERT INTO messages_fts_trigram (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)",
    );
    const triExists = db.prepare("SELECT 1 FROM messages_fts_trigram WHERE message_id = ? LIMIT 1");
    // Mirror the live insert path's skip rules so the sidecar holds exactly
    // what unicode61 holds — no system rows, no streaming intermediates.
    const rows = db.prepare(
      `SELECT message_id, thread_id, role, message, created_at FROM messages
       WHERE role NOT IN ('system', 'systemmessage', 'aimessagechunk')`,
    ).all() as Array<{ message_id: string; thread_id: string; role: string; message: Buffer | string; created_at: number }>;
    let added = 0;
    const tx = db.transaction(() => {
      for (const r of rows) {
        if (triExists.get(r.message_id)) continue;
        let raw: any;
        try { raw = JSON.parse(Buffer.isBuffer(r.message) ? inflateSync(r.message).toString("utf8") : String(r.message)); } catch { continue; }
        const content = extractMessageContentForFts(raw);
        if (content) { triInsert.run(r.message_id, r.thread_id, r.role, r.created_at, content); added++; }
      }
    });
    tx();
    if (added) log.info({ threadId, added }, "trigram FTS sidecar backfilled");
    return added;
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, "trigram FTS backfill failed");
    return 0;
  } finally { db.close(); }
}

/** Normalise + externalise every message in a legacy session, rewriting rows
 *  in place. Two passes — the permanent `messages` archive and each live
 *  checkpoint's channel_values.messages — share one normaliser that strips
 *  the spread-form lc_kwargs duplication and externalises oversized content.
 *  Idempotent; safe before prune (archive survives, rewrites are atomic/row). */
export async function migrateExternalizeBlobs(threadId: string, threshold: number): Promise<{ scanned: number; rewritten: number; externalised: number; bytesSaved: number }> {
  if (threshold <= 0 || !existsSync(dbPath(threadId))) return { scanned: 0, rewritten: 0, externalised: 0, bytesSaved: 0 };
  let scanned = 0;
  let rewritten = 0;
  let externalised = 0;
  let bytesSaved = 0;
  const db = openDb(threadId);
  try {
    const rows = db.prepare(`SELECT message_id, message FROM messages WHERE thread_id = ?`).all(threadId) as Array<{ message_id: string; message: Buffer | string }>;
    const updateMsg = db.prepare(`UPDATE messages SET message = ? WHERE message_id = ?`);
    for (const r of rows) {
      scanned++;
      let raw: any;
      try { raw = JSON.parse(Buffer.isBuffer(r.message) ? inflateSync(r.message).toString("utf8") : String(r.message)); } catch { continue; }
      const ext = await externalizeStateMessages(threadId, [raw], threshold);
      if (!ext.changed) continue;
      const next = ext.messages[0];
      if (!next || next === raw) continue;
      updateMsg.run(deflateSync(Buffer.from(JSON.stringify(next), "utf8")), r.message_id);
      rewritten++;
      bytesSaved += ext.bytesSaved;
      externalised += ext.externalized;
    }
    // Live checkpoint rows carry the same spread-form messages in
    // channel_values; run the identical pass so the current state row reclaims
    // the lc_kwargs duplication the archive pass above doesn't reach.
    const cps = db.prepare(`SELECT rowid, checkpoint FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL`).all(threadId) as Array<{ rowid: number; checkpoint: Buffer | string }>;
    const updateCp = db.prepare(`UPDATE checkpoints SET checkpoint = ? WHERE rowid = ?`);
    for (const c of cps) {
      let cp: any;
      try { cp = decodeCheckpoint(c.checkpoint); } catch { continue; }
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
  } finally { db.close(); }
  return { scanned, rewritten, externalised, bytesSaved };
}

/** One-time page_size shrink: rebuild the db with `page_size = 2048` via
 *  `VACUUM INTO`, halving the unused tail of each page (the largest single
 *  source of bloat in already-compact small dbs — main 1.3M → ~1.15M).
 *  Skipped silently when another process holds the db (file lock) or the
 *  page_size is already ≤ 2048. Idempotent. */
export function migratePageSize(threadId: string): boolean {
  if (!existsSync(dbPath(threadId))) return false;
  let cur: number;
  try { const probe = new Database(dbPath(threadId), { readonly: true }); cur = Number(probe.pragma("page_size", { simple: true })); probe.close(); } catch { return false; }
  if (cur <= 2048) return false;
  const src = dbPath(threadId);
  const dst = `${src}.new`;
  let db: Database.Database;
  try { db = new Database(src); } catch { return false; }
  try {
    try { unlinkSync(dst); } catch { /* absent */ }
    db.pragma("journal_mode = DELETE");
    db.pragma("page_size = 2048");
    db.exec(`VACUUM INTO '${dst.replace(/\\/g, "/")}'`);
    db.close();
    try { unlinkSync(src + "-wal"); } catch { /* absent */ }
    try { unlinkSync(src + "-shm"); } catch { /* absent */ }
    unlinkSync(src);
    renameSync(dst, src);
    return true;
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, "page_size migration skipped (db locked?)");
    try { db.close(); } catch { /* already closed */ }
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
    const rows = db.prepare(
      `SELECT checkpoint FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL`,
    ).all(threadId) as Array<{ checkpoint: Buffer | string }>;
    db.close();
    let synced = 0;
    for (const r of rows) {
      try {
        const cp = decodeCheckpoint(r.checkpoint);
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
