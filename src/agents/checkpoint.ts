import { MemorySaver } from "@langchain/langgraph";
import type { RunnableConfig } from "@langchain/core/runnables";
import Database from "better-sqlite3";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import logger from "@/utils/logger.js";
import { getLuckyDir } from "@/config/index.js";

const SESSIONS_DIR = join(getLuckyDir(), "sessions");

function dbPath(threadId: string) { return join(SESSIONS_DIR, threadId, "checkpoints.db"); }
const log = logger("checkpoint");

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
  // Compact per-message usage log — populated by pruneOldCheckpoints when
  // it scans checkpoints and extracts `usage_metadata` off each
  // assistant message. Lets `loadAllHistoricalMessages` answer cumulative
  // usage without walking the full checkpoints table, so we can prune the
  // `checkpoint` column to NULL for any row older than the kept window.
  // Indexed by (thread_id, created_at) for fast per-day / per-session
  // rollups. message_id is the dedup key.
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
  // Layer 2 — Session Archive FTS5 (Hermes §"FTS5 全文索引"). External
  // content table so we can filter by thread_id / role / created_at
  // without re-indexing content on every message read. Tokenised with
  // unicode61 (built-in, handles CJK via trigram when combined with
  // `tokenchars`). Inserts happen on every checkpoint put so the
  // search index stays current; pruned checkpoints leave their
  // messages in FTS (small, no big-blob payload) — cold recall
  // returns snippet + role + ts even when the underlying
  // checkpoint was deleted.
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    message_id UNINDEXED,
    thread_id UNINDEXED,
    role UNINDEXED,
    created_at UNINDEXED,
    content,
    tokenize = 'unicode61 remove_diacritics 1'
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
    ).run(thread_id, checkpoint_ns, cid, parent, JSON.stringify(checkpoint), JSON.stringify(metadata));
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
          return { checkpoint: JSON.parse((latest as any).checkpoint), metadata: JSON.parse((latest as any).metadata) };
        } catch { return undefined; }
      }
      return undefined;
    }
    try {
      return { checkpoint: JSON.parse((row as any).checkpoint), metadata: JSON.parse((row as any).metadata) };
    } catch {
      return undefined;
    }
  }

  deleteThread(): void {
    this.db.prepare("DELETE FROM checkpoints WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM writes WHERE thread_id=?").run(this.threadId);
    this.db.prepare("DELETE FROM usage_log WHERE thread_id=?").run(this.threadId);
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
    // Mirror the new checkpoint payload into the FTS5 archive
    // (Hermes Layer 2). Best-effort — a sync failure must never
    // break the agent run.
    const tid = (config.configurable?.thread_id as string) || this.store(config).threadId;
    syncCheckpointToFts(tid, checkpoint);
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

/** How many recent checkpoints to keep full payload for. Anything older
 *  has its `checkpoint` JSON nulled out (preserving lineage columns for
 *  parent_checkpoint_id traversal) once its per-message usage has been
 *  copied into `usage_log`. The latest one is always kept full — that's
 *  the live state the graph reads back on next invocation.
 *
 *  Why 1 (not e.g. 20): chat sessions are linear — the user never
 *  branches or replays. The latest checkpoint already contains the
 *  compacted summary plus the recent messages, which IS the full
 *  visible context after compaction. Older checkpoints only carry
 *  copies of the same state (LangGraph writes the full channel_values
 *  on every put, so they're byte-identical except for one or two new
 *  messages) — keeping them around just duplicates the same ~1.35 MB
 *  over and over. Cumulative usage moves into `usage_log` and survives
 *  the prune. Net: ~1.35 MB checkpoint + ~1 MB usage_log = ~2.4 MB,
 *  down from gigabytes. */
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

/** Walk every checkpoint for `threadId`, extract per-message usage, copy
 *  it into `usage_log`, then DELETE any row outside the kept window.
 *  Reads `usage_metadata` from the LangChain-standard location
 *  (`message.usage_metadata`, falling back to `message.kwargs.usage_metadata`
 *  for {lc:1,...} dicts) — never guesses at provider-specific shapes,
 *  never invents numbers. Returns the row counts + sqlite-reported sizes
 *  for visibility.
 *
 *  DELETE (not NULL-update) is required because the `checkpoints.checkpoint`
 *  column is `NOT NULL` — that's the schema SqliteSaver.put depends on.
 *  After delete + VACUUM the freed pages go back to the filesystem. The
 *  latest checkpoint is preserved so cold-start graph reads still find
 *  the live state; cumulative usage is preserved in `usage_log`. The
 *  parent_checkpoint_id chain breaks at the deletion boundary, but
 *  chat sessions never walk back from the latest — they always resume
 *  from the head. */
export function pruneOldCheckpoints(threadId: string, keepRecent = KEEP_RECENT_CHECKPOINTS): PruneResult {
  const db = openDb(threadId);
  try {
    const bytesBefore = (db.prepare("SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()").get() as { b: number }).b;
    const rows = db.prepare(
      `SELECT rowid, checkpoint_id, checkpoint, created_at FROM checkpoints
       WHERE thread_id = ? AND checkpoint IS NOT NULL
       ORDER BY created_at ASC`,
    ).all(threadId) as Array<{ rowid: number; checkpoint_id: string; checkpoint: string; created_at: number }>;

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
    // Orphan writes: rows whose parent checkpoint just got deleted.
    // Without this, the writes table grows unbounded — a 1.6 GB session
    // accumulated 126 MB of stale pending writes keyed off checkpoint ids
    // that no longer exist.
    const deleteOrphanWrites = db.prepare(
      `DELETE FROM writes WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`,
    );

    let prunedRows = 0;
    let usageRows = 0;
    let prunedWrites = 0;
    const tx = db.transaction(() => {
      for (const row of rows) {
        if (keepIds.has(row.checkpoint_id)) continue;
        // Pull every assistant message's usage_metadata and write it into
        // usage_log. We walk the JSON ourselves — `usage_metadata` is the
        // LangChain-standard field on AI responses, present at the same
        // path whether the message is a live BaseMessage or a serialised
        // {lc:1, kwargs:{...}} dict from a checkpoint round-trip.
        // Message id lives at `kwargs.id` (or `kwargs.additional_kwargs.id`
        // for legacy Anthropic format) — NOT at `id` itself, which holds
        // the lc constructor path `["langchain_core","messages","AIMessage"]`.
        let cp: any;
        try { cp = JSON.parse(row.checkpoint); } catch { cp = null; }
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
    // Reclaim the freed pages. SQLite VACUUM rebuilds the file in-place
    // and can take seconds on a 1+ GB db; we accept the cost because the
    // whole point of pruning is to get the file size down — leaving it
    // sparse still hits the user's disk quota.
    db.exec(`VACUUM`);
    const bytesAfter = (db.prepare("SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()").get() as { b: number }).b;
    return { threadId, totalRows: rows.length, prunedRows, prunedWrites, usageRows, bytesBefore, bytesAfter };
  } finally {
    db.close();
  }
}

// ── FTS5 index sync + query (Hermes Layer 2 cold recall) ──────────────

/** Push messages from a checkpoint payload into the FTS5 index.
 *  Called on every SqliteSaver.put so the index stays current with
 *  the latest state. Deterministic rowids (hashed from message_id)
 *  make repeated syncs idempotent — same message id → same rowid,
 *  so re-pushing the same checkpoint upserts instead of duplicating.
 *  Best-effort: a sync failure is logged and swallowed so the
 *  agent run isn't blocked. */
export function syncCheckpointToFts(threadId: string, checkpointPayload: unknown): void {
  try {
    const cp: any = checkpointPayload;
    const messages: any[] = cp?.channel_values?.messages ?? [];
    if (messages.length === 0) return;
    const dir = join(SESSIONS_DIR, threadId);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const db = openDb(threadId);
    try {
      // DELETE-then-INSERT makes re-sync idempotent without depending on
      // hash collisions producing unique rowids (FTS5 uses rowid as
      // primary key; INSERT OR REPLACE on a contentless FTS table
      // doesn't always do what you want). Cheap because the message_id
      // lookup is a constant-time hash join.
      const deleteStmt = db.prepare("DELETE FROM messages_fts WHERE message_id = ?");
      const insert = db.prepare(
        "INSERT INTO messages_fts (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)",
      );
      const tx = db.transaction(() => {
        for (const m of messages) {
          const id = m?.kwargs?.id ?? m?.id;
          if (typeof id !== "string" || !id) continue;
          const role = String(m?.id?.[m.id.length - 1] ?? m?.type ?? "unknown").toLowerCase();
          const content = extractMessageContentForFts(m);
          if (!content) continue;
          const createdAt = m?.kwargs?.additional_kwargs?.createdAt
            ?? m?.additional_kwargs?.createdAt
            ?? Date.now();
          deleteStmt.run(id);
          insert.run(id, threadId, role, createdAt, content);
        }
      });
      tx();
    } finally { db.close(); }
  } catch (e) {
    log.warn({ threadId, err: (e as Error).message }, "FTS sync failed");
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

/** FTS5 search (Hermes §"session_search tool"). Filters by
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
  // Hermes §"LLM 摘要": callers typically type fragments, not full phrases.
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
        `SELECT message_id, thread_id, role, created_at, snippet(messages_fts, 5, '...', '...', '...') AS snippet, rank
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

/** Backfill FTS for every checkpoint of a thread. Idempotent —
 *  safe to re-run after schema migrations or after adopting the
 *  feature on existing data. Used by `lucky session reindex <id>` */
export function reindexThreadFts(threadId: string): number {
  const fpath = dbPath(threadId);
  if (!existsSync(fpath)) return 0;
  const db = new Database(fpath, { readonly: true });
  try {
    const rows = db.prepare(
      `SELECT checkpoint FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL`,
    ).all(threadId) as Array<{ checkpoint: string }>;
    db.close();
    let synced = 0;
    for (const r of rows) {
      try {
        const cp = JSON.parse(r.checkpoint);
        syncCheckpointToFts(threadId, cp);
        synced++;
      } catch {}
    }
    return synced;
  } catch {
    db.close();
    return 0;
  }
}
