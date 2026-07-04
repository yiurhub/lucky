import { MemorySaver } from "@langchain/langgraph";
import type { RunnableConfig } from "@langchain/core/runnables";
import Database from "better-sqlite3";
import { join } from "path";
import { existsSync, mkdirSync, unlinkSync, renameSync } from "fs";
import { readdir } from "node:fs/promises";
import { deflateSync, inflateSync } from "node:zlib";
import logger from "@/utils/logger.js";
import { getLuckyDir, loadConfig } from "@/config/index.js";
import { externalizeStateMessages } from "@/services/blobs.js";

const SESSIONS_DIR = join(getLuckyDir(), "sessions");

function dbPath(threadId: string) { return join(SESSIONS_DIR, threadId, "checkpoints.db"); }
const log = logger("checkpoint");

/** Checkpoint payloads live zlib-deflated in the `checkpoint` column —
 *  compression is an internal storage detail; the column name and its
 *  LangGraph semantics are unchanged. Legacy rows written as plain JSON text
 *  still decode (a Buffer is inflated, a string is parsed as-is), so reads are
 *  backward-compatible with no migration required. */
function encodeCheckpoint(obj: unknown): Buffer {
  return deflateSync(Buffer.from(JSON.stringify(obj), "utf8"));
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
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    message_id UNINDEXED,
    thread_id UNINDEXED,
    role UNINDEXED,
    created_at UNINDEXED,
    content,
    tokenize = 'unicode61 remove_diacritics 1'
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

  put(checkpoint: any, metadata: any, config?: RunnableConfig): void {
    const { thread_id = this.threadId, checkpoint_ns = "" } = config?.configurable ?? {};
    const cp = checkpoint.checkpoint ?? checkpoint;
    const cid = cp.id ?? cp.checkpoint_id ?? crypto.randomUUID();
    const parent = cp.parent_checkpoint_id ?? null;
    this.db.prepare(
      `INSERT OR REPLACE INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, unixepoch()*1000)`,
    ).run(thread_id, checkpoint_ns, cid, parent, encodeCheckpoint(checkpoint), JSON.stringify(metadata));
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
          return { checkpoint: decodeCheckpoint((latest as any).checkpoint), metadata: JSON.parse((latest as any).metadata) };
        } catch { return undefined; }
      }
      return undefined;
    }
    try {
      return { checkpoint: decodeCheckpoint((row as any).checkpoint), metadata: JSON.parse((row as any).metadata) };
    } catch {
      return undefined;
    }
  }

  deleteThread(): void {
    this.db.prepare("DELETE FROM checkpoints WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM writes WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM usage_log WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM messages WHERE thread_id=?").run(this.threadId);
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
    this.store(config).put(checkpoint, metadata, config);
    // Mirror messages into the archive + FTS index (best-effort).
    const tid = (config.configurable?.thread_id as string) || this.store(config).threadId;
    syncCheckpoint(tid, checkpoint);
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
    const s = this.stores.get(threadId);
    if (s) {
      s.deleteThread();
      s.close();
      this.stores.delete(threadId);
    }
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
          const messages: any[] = cp?.channel_values?.messages ?? [];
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
    // Reclaim freed pages — only when enough to justify VACUUM's full rewrite.
    const freeBytes = (db.prepare("SELECT freelist_count*page_size AS b FROM pragma_freelist_count(), pragma_page_size()").get() as { b: number }).b;
    if (freeBytes >= VACUUM_MIN_FREE_BYTES) db.exec(`VACUUM`);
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
    const messages: any[] = cp?.channel_values?.messages ?? [];
    if (messages.length === 0) return;
    const dir = join(SESSIONS_DIR, threadId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const db = openDb(threadId);
    try {
      const ftsDelete = db.prepare("DELETE FROM messages_fts WHERE message_id = ?");
      const ftsInsert = db.prepare(
        "INSERT INTO messages_fts (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)",
      );
      // UPSERT keeps rowid stable (order preserved) while letting a later,
      // fuller version of the same message id (e.g. usage stamped after a
      // stream) overwrite the earlier one.
      const archiveUpsert = db.prepare(
        `INSERT INTO messages (message_id, thread_id, role, message, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(message_id) DO UPDATE SET message=excluded.message, role=excluded.role, created_at=excluded.created_at`,
      );
      const tx = db.transaction(() => {
        for (const m of messages) {
          const id = m?.kwargs?.id ?? m?.id;
          if (typeof id !== "string" || !id) continue;
          const role = String(Array.isArray(m?.id) ? m.id[m.id.length - 1] : (m?.type ?? "unknown")).toLowerCase();
          const createdAt = m?.kwargs?.additional_kwargs?.createdAt
            ?? m?.additional_kwargs?.createdAt
            ?? Date.now();
          // Archive every message, whatever its content shape (lossless).
          archiveUpsert.run(id, threadId, role, encodeCheckpoint(m), createdAt);
          // FTS skips AIMessageChunk — streaming intermediates fully superseded
          // by their parent AIMessage; indexing them doubles FTS size with
          // duplicate hits. Archive keeps them; search still finds the final.
          if (role === "aimessagechunk") continue;
          const content = extractMessageContentForFts(m);
          if (content) {
            ftsDelete.run(id);
            ftsInsert.run(id, threadId, role, createdAt, content);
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

/** FTS5 search for session_search. Filters by
 *  thread_id(s) + role. Returns snippet + ts + role + id. Caller
 *  feeds hits into the LLM for summarisation. */
export function searchFts(opts: {
  query: string;
  threadIds?: string[];
  roles?: string[];
  limit?: number;
}): FtsHit[] {
  const { query, threadIds, roles, limit = 10 } = opts;
  if (!query?.trim()) return [];
  // Tokenize + prefix-match: "what was the user" → "what"* AND "was"* AND "user"*
  // Callers typically type fragments, not full phrases — prefix-match
  // each token so a partial word still finds the full thought.
  const ftsQuery = query.trim().split(/\s+/).filter(Boolean).map((t) => {
    const safe = t.replace(/[^\p{L}\p{N}_]/gu, " ").trim();
    return safe ? `"${safe}"*` : "";
  }).filter(Boolean).join(" AND ");
  if (!ftsQuery) return [];

  const dbPaths = (threadIds && threadIds.length > 0 ? threadIds : ["main"])
    .map((t) => join(SESSIONS_DIR, t, "checkpoints.db"));
  const hits: FtsHit[] = [];
  for (const dbPath of dbPaths) {
    if (!existsSync(dbPath)) continue;
    let db: Database.Database | null = null;
    try {
      db = new Database(dbPath, { readonly: true });
      const roleFilter = roles && roles.length > 0 ? `AND role IN (${roles.map(() => "?").join(",")})` : "";
      const params: any[] = [ftsQuery, ...(roles ?? [])];
      const rows = db.prepare(
        `SELECT message_id, thread_id, role, created_at, snippet(messages_fts, 4, '...', '...', '...', 16) AS snippet, rank
         FROM messages_fts
         WHERE messages_fts MATCH ? ${roleFilter}
         ORDER BY rank ASC LIMIT ?`,
      ).all(...params, limit) as any[];
      for (const r of rows) hits.push(r);
    } catch {
      // FTS table may not exist on cold sessions — skip silently.
    } finally { db?.close(); }
  }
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
    // FTS5 optimize — merges segments and reclaims shadow-table pages.
    db.exec(`INSERT INTO messages_fts(messages_fts) VALUES('optimize')`);
  } catch { /* table missing */ } finally { db.close(); }
}

/** Rebuild the FTS index with the current `unicode61` tokenizer when a session
 *  was created with the older, much larger `trigram` one — or when shadow data
 *  from a prior trigram install is still bloating the file (FTS5's DROP+CREATE
 *  alone leaves the old shadow blocks orphaned). Detects both via schema scan
 *  and shadow-data size sanity check. Idempotent. */
export function migrateFtsTokenizer(threadId: string): boolean {
  if (!existsSync(dbPath(threadId))) return false;
  const db = openDb(threadId);
  try {
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='messages_fts'").get() as { sql: string } | undefined;
    const mainRows = (db.prepare("SELECT count(*) AS c FROM messages_fts").get() as { c: number }).c;
    const shadowRows = (db.prepare("SELECT count(*) AS c FROM messages_fts_data").get() as { c: number }).c;
    const trigramSchema = schema && /tokenize\s*=\s*'trigram'/i.test(schema.sql);
    // trigram indexes every 3-gram → ~30× more shadow rows than unicode61 for
    // the same corpus. Threshold: shadow > 4× main means leftover trigram payload.
    const trigramShadow = mainRows > 0 && shadowRows > mainRows * 4;
    if (!trigramSchema && !trigramShadow) return false;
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

/** Force-prune: always keeps 1 checkpoint, recompresses, and VACUUMs — bypasses
 *  the "already compact" early return. Called after every graph finalize so each
 *  turn starts clean. Best-effort; runs in its own db connection so it doesn't
 *  contend with the live SessionStore write. */
export function forceSessionPrune(threadId: string): PruneResult | null {
  if (!existsSync(dbPath(threadId))) return null;
  return pruneOldCheckpoints(threadId);
}

/** Run maintainSession across every session dir, yielding to the event loop
 *  between sessions so a large sweep never blocks request handling. */
export async function sweepSessionMaintenance(): Promise<void> {
  if (!existsSync(SESSIONS_DIR)) return;
  let names: string[] = [];
  try {
    names = (await readdir(SESSIONS_DIR, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch { return; }
  for (const name of names) {
    try {
      const r = maintainSession(name);
      if (r && (r.prunedRows > 0 || r.bytesBefore !== r.bytesAfter)) log.info({ threadId: name, prunedRows: r.prunedRows, bytesBefore: r.bytesBefore, bytesAfter: r.bytesAfter }, "session maintained");
    } catch (e) { log.warn({ threadId: name, err: (e as Error).message }, "maintenance failed"); }
    await new Promise((res) => setImmediate(res));
  }
}

let _maintenanceTimer: NodeJS.Timeout | null = null;

/** Start background session maintenance: an immediate sweep plus a periodic
 *  one. The timer is unref'd so it never keeps a short-lived process alive.
 *  Called by long-lived entry points (serve/TUI); a no-op if already started. */
export function startBackgroundMaintenance(intervalMs = 10 * 60_000): void {
  if (_maintenanceTimer) return;
  void sweepSessionMaintenance().catch(() => {});
  _maintenanceTimer = setInterval(() => { void sweepSessionMaintenance().catch(() => {}); }, intervalMs);
  _maintenanceTimer.unref?.();
}

/** One-time migration for legacy sessions: walk every archived message, find
 *  ones with oversized ToolMessage content still embedded, externalise to
 *  blob storage, and rewrite the row in place. Idempotent — already-externalised
 *  rows (content is a serialised BlobRef) are skipped on re-run. Safe to call
 *  before prune: archive survives, and rewrite is atomic per row. */
export function migrateExternalizeBlobs(threadId: string, threshold: number): { scanned: number; externalised: number; bytesSaved: number } {
  if (threshold <= 0 || !existsSync(dbPath(threadId))) return { scanned: 0, externalised: 0, bytesSaved: 0 };
  // IMPORTANT: only touch archive rows, NOT the live checkpoint. The live
  // checkpoint's `channel_values.messages` is the next-turn LLM context —
  // replacing `image_url.url` data URLs with `{blob, mime, size}` refs breaks
  // image rendering (the provider gets an invalid URL). Archive rows are for
  // the `/history` view, never fed to the model.
  let scanned = 0;
  let externalised = 0;
  let bytesSaved = 0;
  const db = openDb(threadId);
  try {
    const rows = db.prepare(`SELECT message_id, message FROM messages WHERE thread_id = ?`).all(threadId) as Array<{ message_id: string; message: Buffer | string }>;
    const update = db.prepare(`UPDATE messages SET message = ? WHERE message_id = ?`);
    for (const r of rows) {
      scanned++;
      let raw: any;
      try { raw = JSON.parse(Buffer.isBuffer(r.message) ? inflateSync(r.message).toString("utf8") : String(r.message)); } catch { continue; }
      const ext = externalizeStateMessages(threadId, [raw], threshold);
      if (!ext.changed || !ext.externalized) continue;
      const rewritten = ext.messages[0];
      if (!rewritten || rewritten === raw) continue;
      update.run(deflateSync(Buffer.from(JSON.stringify(rewritten), "utf8")), r.message_id);
      bytesSaved += ext.bytesSaved;
      externalised += ext.externalized;
    }
  } finally { db.close(); }
  return { scanned, externalised, bytesSaved };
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

/** Idempotent per-session maintenance: migrate FTS tokenizer + externalise
 *  legacy blobs + backfill archive, then prune + recompress + VACUUM only when
 *  there's real work. */
export function maintainSession(threadId: string): PruneResult | null {
  if (!existsSync(dbPath(threadId))) return null;
  const ftsRebuilt = migrateFtsTokenizer(threadId);
  const db = openDb(threadId);
  let liveCount = 0, freeBytes = 0, archived = 0, uncompressed = 0;
  try {
    liveCount = (db.prepare("SELECT count(*) AS c FROM checkpoints WHERE checkpoint IS NOT NULL").get() as { c: number }).c;
    freeBytes = (db.prepare("SELECT freelist_count*page_size AS b FROM pragma_freelist_count(), pragma_page_size()").get() as { b: number }).b;
    archived = (db.prepare("SELECT count(*) AS c FROM messages WHERE thread_id = ?").get(threadId) as { c: number }).c;
    uncompressed = (db.prepare("SELECT count(*) AS c FROM checkpoints WHERE checkpoint IS NOT NULL AND typeof(checkpoint)='text'").get() as { c: number }).c;
  } finally { db.close(); }
  if ((archived === 0 && liveCount > 0) || ftsRebuilt) { reindexThreadFts(threadId); rebuildFts(threadId); }
  // Always optimize FTS — cheap (`'optimize'` merges segments) and reclaims
  // shadow-table pages even when no trigram rebuild is needed.
  rebuildFts(threadId);
  // After a trigram FTS rebuild the freed shadow pages need VACUUM to reclaim
  // them. Open a fresh connection — the earlier one is closed by now.
  if (ftsRebuilt) { const vdb = openDb(threadId); try { vdb.exec(`VACUUM`); } catch { /* locked — defer */ } finally { vdb.close(); } }
  // Externalise legacy embedded content (idempotent — already-externalised rows skipped).
  try {
    const threshold = loadConfig().compaction.blobExternalizeBytes;
    const m = migrateExternalizeBlobs(threadId, threshold);
    if (m.externalised > 0) log.info({ threadId, ...m }, "legacy blobs externalised");
  } catch (e) { log.warn({ threadId, err: (e as Error).message }, "externalise failed"); }
  // One-time page_size shrink (4096 → 2048). Skipped when db is locked.
  if (migratePageSize(threadId)) log.info({ threadId }, "page_size migrated to 2048");
  // Always run pruneOldCheckpoints — it now does conditional VACUUM inside,
  // so already-compact sessions only pay the orphan-writes sweep + a couple of
  // cheap reads. The early-return we used to short-circuit here cost us the
  // orphan sweep on sessions whose free space had been reclaimed by an earlier
  // FTS optimize.
  return pruneOldCheckpoints(threadId);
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
