/** Checkpoint + archive readers. Read SQLite directly so the renderer can
 *  hydrate large transcripts without LangGraph re-constituting the full
 *  state graph in memory. mtime-cached via cache.ts. */
import { join } from "path";
import { existsSync } from "fs";
import { cachedByMtimes } from "@/services/bootstrap/cache.js";
import { inflateMessages } from "@/services/session/blobs.js";
import { decodeCheckpoint } from "@/agents/checkpoint/index.js";
import type { SessionMessage } from "./types.js";
import { SESSIONS_DIR } from "./config.js";
import { invalidateCacheFor } from "./config.js";
import { buildToolCallIndexPublic, normalizeMessage } from "./normalize.js";

/** Read the full conversation from the LATEST checkpoint for the given session.
 *  Source of truth for SessionDetail view. Post-compaction messages are gone here;
 *  use `loadAllHistoricalMessages` for compaction-immutable totals. */
export async function loadFullMessages(sessionId: string): Promise<SessionMessage[]> {
  // Cache key on .db only — SQLite rewrites -wal on every checkpoint, so its
  // mtime shifts on writes unrelated to the caller; .db mtime is the stable signal.
  const files = [join(SESSIONS_DIR, sessionId, "checkpoints.db")];
  return cachedByMtimes(`full:${sessionId}`, files, async () => {
    const dbPath = join(SESSIONS_DIR, sessionId, "checkpoints.db");
    if (!existsSync(dbPath)) return [];
    return readLatestCheckpointMessagesFromSqlite(dbPath, sessionId);
  });
}

/** Single-row reader for the latest checkpoint's `channel_values.messages`.
 *  Used by the live SessionDetail view (current state, post any compaction). */
async function readLatestCheckpointMessagesFromSqlite(dbPath: string, threadId: string): Promise<SessionMessage[]> {
  const mod = await import("better-sqlite3");
  const Database = (mod as unknown as { default?: unknown }).default ?? mod;
  const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
  try {
    const row = db.prepare(
      `SELECT checkpoint FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
    ).get(threadId) as { checkpoint: string } | undefined;
    if (!row) return [];
    let cp: any;
    try { cp = decodeCheckpoint(row.checkpoint); } catch { return []; }
    const raw = cp?.channel_values?.messages;
    const messages: unknown[] = Array.isArray(raw) ? raw : [];
    if (messages.length === 0) return [];
    const toolCallIndex = buildToolCallIndexPublic(messages);
    const fallback = Date.now();
    return messages.map((raw, i) => normalizeMessage(raw, i, fallback, toolCallIndex));
  } finally {
    db.close();
  }
}

/** Walk every checkpoint ever written and union messages, deduped by id.
 *  Survives compaction (older checkpoints keep their AI messages + usage_metadata).
 *  Reads SQLite directly to avoid LangGraph hydration blowing up the heap;
 *  merges non-pruned checkpoints with stubs from `usage_log` post-prune. */
export async function loadAllHistoricalMessages(sessionId: string): Promise<SessionMessage[]> {
  const dir = join(SESSIONS_DIR, sessionId);
  const dbPath = join(dir, "checkpoints.db");
  const files = [dbPath];
  return cachedByMtimes(`hist:${sessionId}`, files, async () => {
    if (!existsSync(dbPath)) return [];
    return readAllCheckpointMessagesFromSqlite(dbPath, sessionId);
  });
}

/** Complete transcript from the permanent `messages` archive: every message
 *  ever seen, deduped by id, full content, in first-seen (rowid) order. This
 *  is what the session-detail / `/history` view shows — it survives compaction
 *  and checkpoint pruning. Falls back to the latest checkpoint window when the
 *  archive is empty (a brand-new session before its first sync). */
export async function loadArchivedMessages(sessionId: string, opts?: { inflate?: boolean }): Promise<SessionMessage[]> {
  const dbPath = join(SESSIONS_DIR, sessionId, "checkpoints.db");
  const inflate = !!opts?.inflate;
  return cachedByMtimes(`archive:${sessionId}:${inflate ? "i" : "n"}`, [dbPath], async () => {
    if (!existsSync(dbPath)) return [];
    const mod = await import("better-sqlite3");
    const Database = (mod as unknown as { default?: unknown }).default ?? mod;
    const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
    const raws: unknown[] = [];
    try {
      const rows = db.prepare(
        `SELECT message FROM messages WHERE thread_id = ? ORDER BY rowid ASC`,
      ).all(sessionId) as Array<{ message: Buffer | string }>;
      for (const r of rows) { try { raws.push(decodeCheckpoint(r.message)); } catch { /* skip corrupt row */ } }
    } catch { /* archive table absent on legacy dbs — fall back below */ } finally { db.close(); }
    if (raws.length === 0) return readLatestCheckpointMessagesFromSqlite(dbPath, sessionId);
    // Resolve BlobRefs back to real bytes (images → data URLs, large tool/text
    // → original content) BEFORE normalising — /history is the only reader that
    // shows stored content, and it must match what the LLM saw on the read path.
    const rows = inflate ? await inflateMessages(sessionId, raws) : raws;
    const toolCallIndex = buildToolCallIndexPublic(raws);
    const fallback = Date.now();
    return rows.map((raw, i) => normalizeMessage(raw, i, fallback, toolCallIndex, inflate ? { extractMedia: true } : undefined));
  });
}

/** Read every checkpoint row and union `channel_values.messages`, deduped by id.
 *  Merges non-pruned checkpoints (full content) with usage_log stubs (carried usage
 *  metadata for assistant turns whose parent checkpoint was pruned). */
async function readAllCheckpointMessagesFromSqlite(dbPath: string, threadId: string): Promise<SessionMessage[]> {
  const mod = await import("better-sqlite3");
  const Database = (mod as unknown as { default?: unknown }).default ?? mod;
  const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
  try {
    const all: { msg: SessionMessage; ts: number }[] = [];
    const rows = db.prepare(
      `SELECT checkpoint, created_at FROM checkpoints
       WHERE thread_id = ? AND checkpoint IS NOT NULL
       ORDER BY created_at ASC`,
    ).all(threadId) as Array<{ checkpoint: string; created_at: number }>;
    for (const row of rows) {
      let cp: any;
      try { cp = decodeCheckpoint(row.checkpoint); } catch { continue; }
      const rawMsgs = cp?.channel_values?.messages;
      const messages: unknown[] = Array.isArray(rawMsgs) ? rawMsgs : [];
      if (messages.length === 0) continue;
      const toolCallIndex = buildToolCallIndexPublic(messages);
      const fallback = Date.now();
      messages.forEach((raw, i) => {
        const msg = normalizeMessage(raw, i, fallback, toolCallIndex);
        all.push({ msg, ts: msg.createdAt });
      });
    }
    // Hydrate pruned assistant turns from usage_log so cumulative counters stay accurate.
    const usageRows = db.prepare(
      `SELECT message_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write
       FROM usage_log WHERE thread_id = ? ORDER BY created_at ASC`,
    ).all(threadId) as Array<{
      message_id: string;
      created_at: number;
      total_tokens: number | null;
      input_tokens: number | null;
      output_tokens: number | null;
      cache_read: number | null;
      cache_write: number | null;
    }>;
    for (const u of usageRows) {
      const ts = u.created_at;
      const stub: SessionMessage = {
        id: u.message_id,
        role: "assistant",
        content: "",
        tokenCount: 0,
        createdAt: ts,
        ...(u.total_tokens != null ? { usageTokens: u.total_tokens } : {}),
        ...(u.output_tokens != null ? { outputTokens: u.output_tokens } : {}),
        ...(u.input_tokens != null ? { inputTokens: u.input_tokens } : {}),
        ...(u.cache_read != null ? { cacheRead: u.cache_read } : {}),
        ...(u.cache_write != null ? { cacheWrite: u.cache_write } : {}),
      };
      all.push({ msg: stub, ts });
    }
    all.sort((a, b) => a.ts - b.ts);
    const byId = new Map<string, SessionMessage>();
    for (const { msg } of all) {
      const existing = byId.get(msg.id);
      // Prefer the full-content version; only fall back to stub when no in-checkpoint copy survived.
      if (!existing || (existing.content === "" && msg.content !== "")) {
        byId.set(msg.id, msg);
      }
    }
    return [...byId.values()];
  } finally {
    db.close();
  }
}

/** Permanently delete one message from a session: drop it from the live LLM
 *  context (latest checkpoint) AND from the permanent `messages` archive + FTS
 *  sidecars so /history and search stop returning it. The checkpoint edit goes
 *  through `RemoveMessage` — LangGraph's sanctioned delete, applied by the
 *  addMessages reducer without a model turn — so a later turn no longer sees
 *  the removed message. The archive is append-only, so updateState alone leaves
 *  the row behind; the direct DELETE closes that gap. Best-effort throughout:
 *  a cold agent / missing table degrades to "removed where it exists". */
export async function deleteSessionMessage(sessionId: string, msgId: string): Promise<boolean> {
  if (!msgId) return false;
  try {
    const { updateAgentState } = await import("@/agents/index.js");
    const { RemoveMessage } = await import("@langchain/core/messages");
    await updateAgentState(sessionId, { messages: [new RemoveMessage({ id: msgId })] });
  } catch { /* agent cold / id absent in checkpoint — archive pass still runs */ }
  const dbPath = join(SESSIONS_DIR, sessionId, "checkpoints.db");
  if (existsSync(dbPath)) {
    try {
      const mod = await import("better-sqlite3");
      const Database = (mod as unknown as { default?: unknown }).default ?? mod;
      const db = new (Database as new (p: string) => any)(dbPath);
      try {
        db.prepare("DELETE FROM messages WHERE thread_id = ? AND message_id = ?").run(sessionId, msgId);
        for (const t of ["messages_fts", "messages_fts_trigram"]) {
          try { db.prepare(`DELETE FROM ${t} WHERE thread_id = ? AND message_id = ?`).run(sessionId, msgId); } catch { /* sidecar table may not exist on a cold db */ }
        }
      } finally {
        db.close();
      }
    } catch { /* db unreadable / locked — best-effort */ }
  }
  invalidateCacheFor(sessionId);
  return true;
}