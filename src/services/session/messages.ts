/** Checkpoint + archive readers. Read SQLite directly so the renderer can
 *  hydrate large transcripts without LangGraph re-constituting the full
 *  state graph in memory. mtime-cached via cache.ts. */
import { join } from "path";
import { existsSync } from "fs";
import { cachedByMtimes } from "@/services/bootstrap/cache.js";
import { inflateMessages } from "@/services/session/blobs.js";
import { decodeCheckpoint, loadUsageRows } from "@/agents/checkpoint/index.js";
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

/** Read the latest checkpoint's raw `channel_values.messages` (un-normalised).
 *  Shared by `loadFullMessages` and the archive-empty fallback in
 *  `loadArchivedMessages` so both paths resolve BlobRefs the same way. */
async function readLatestCheckpointRaw(dbPath: string, threadId: string): Promise<unknown[]> {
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
    return Array.isArray(raw) ? raw : [];
  } finally {
    db.close();
  }
}

/** Single-row reader for the latest checkpoint's `channel_values.messages`.
 *  Used by the live SessionDetail view (current state, post any compaction). */
async function readLatestCheckpointMessagesFromSqlite(dbPath: string, threadId: string): Promise<SessionMessage[]> {
  const messages = await readLatestCheckpointRaw(dbPath, threadId);
  if (messages.length === 0) return [];
  const toolCallIndex = buildToolCallIndexPublic(messages);
  const fallback = Date.now();
  return messages.map((raw) => normalizeMessage(raw, fallback, toolCallIndex));
}

/** Walk every checkpoint ever written and union messages, deduped by id.
 *  Survives compaction (older checkpoints keep their AI messages + usage_metadata).
 *  Reads SQLite directly to avoid LangGraph hydration blowing up the heap;
 *  merges non-pruned checkpoints with usage stubs from the global store. */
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
    if (raws.length === 0) {
      // Archive absent (fresh session / legacy db) — fall back to the latest
      // checkpoint, inflated exactly like the archive path. Without the inflate
      // the attachment dataUrl would be the BlobRef JSON string (broken <img>).
      const latest = await readLatestCheckpointRaw(dbPath, sessionId);
      const rows2 = inflate ? await inflateMessages(sessionId, latest) : latest;
      if (rows2.length === 0) return [];
      const toolCallIndex = buildToolCallIndexPublic(rows2);
      const fallback = Date.now();
      return rows2.map((raw) => normalizeMessage(raw, fallback, toolCallIndex, inflate ? { extractMedia: true } : undefined));
    }
    // Resolve BlobRefs back to real bytes (images → data URLs, large tool/text
    // → original content) BEFORE normalising — /history is the only reader that
    // shows stored content, and it must match what the LLM saw on the read path.
    const rows = inflate ? await inflateMessages(sessionId, raws) : raws;
    const toolCallIndex = buildToolCallIndexPublic(raws);
    const fallback = Date.now();
    return rows.map((raw) => normalizeMessage(raw, fallback, toolCallIndex, inflate ? { extractMedia: true } : undefined));
  });
}

/** Read every checkpoint row and union `channel_values.messages`, deduped by id.
 *  Merges non-pruned checkpoints (full content) with usage stubs from the global
 *  usage store (carried usage metadata for assistant turns whose parent
 *  checkpoint was pruned). */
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
      messages.forEach((raw) => {
        const msg = normalizeMessage(raw, fallback, toolCallIndex);
        all.push({ msg, ts: msg.createdAt });
      });
    }
    // Hydrate pruned assistant turns from the global usage store so cumulative
    // counters stay accurate (usage survives session reset/delete by design).
    for (const u of loadUsageRows(threadId)) {
      const ts = u.createdAt;
      const stub: SessionMessage = {
        id: u.messageId,
        role: "assistant",
        content: "",
        tokenCount: 0,
        createdAt: ts,
        ...(u.totalTokens != null ? { usageTokens: u.totalTokens } : {}),
        ...(u.outputTokens != null ? { outputTokens: u.outputTokens } : {}),
        ...(u.inputTokens != null ? { inputTokens: u.inputTokens } : {}),
        ...(u.cacheRead != null ? { cacheRead: u.cacheRead } : {}),
        ...(u.cacheWrite != null ? { cacheWrite: u.cacheWrite } : {}),
      };
      all.push({ msg: stub, ts });
    }
    all.sort((a, b) => a.ts - b.ts);
    const byId = new Map<string, SessionMessage>();
    for (const { msg } of all) {
      // Id-less rows have nothing to dedup against (archive never stores them).
      if (!msg.id) continue;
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

/** Truncate a session's conversation at `fromMessageId` (inclusive): drop that
 *  message and everything after it from the live checkpoint AND the permanent
 *  archive + FTS, so the next /history load and a later turn both reflect the
 *  cut. Used by regenerate / edit-resend - the caller truncates from the user
 *  message onward, then re-sends the (edited) text as a fresh turn, so the
 *  backend never sees a duplicate user message or a stale assistant reply.
 *  Mirrors deleteSessionMessage's two-store write (syncCheckpoint is UPSERT-
 *  only and won't remove archive rows). Returns false when the id isn't in the
 *  live checkpoint (cold / already-compacted) so the caller can fall back. */
export async function truncateSessionFromMessage(sessionId: string, fromMessageId: string): Promise<boolean> {
  if (!fromMessageId) return false;
  const droppedIds: string[] = [];
  try {
    const { readLatestCheckpoint, persistCheckpoint } = await import("@/agents/checkpoint/index.js");
    const { messageArchiveId } = await import("@/agents/checkpoint/fts.js");
    const r = readLatestCheckpoint(sessionId);
    if (!r) return false;
    const cv = { ...((r.checkpoint?.channel_values) ?? {}) } as Record<string, unknown>;
    const msgs = Array.isArray(cv.messages) ? (cv.messages as any[]) : [];
    let idx = -1;
    for (let i = 0; i < msgs.length; i++) {
      if (messageArchiveId(msgs[i]) === fromMessageId) { idx = i; break; }
    }
    if (idx < 0) return false;
    for (const m of msgs.slice(idx)) {
      const id = messageArchiveId(m);
      if (typeof id === "string") droppedIds.push(id);
    }
    cv.messages = msgs.slice(0, idx);
    await persistCheckpoint(sessionId, cv, { source: "truncate" });
  } catch { /* checkpoint cold / unreadable - archive pass below still runs */ }
  if (droppedIds.length === 0) return false;
  const dbPath = join(SESSIONS_DIR, sessionId, "checkpoints.db");
  if (existsSync(dbPath)) {
    try {
      const mod = await import("better-sqlite3");
      const Database = (mod as unknown as { default?: unknown }).default ?? mod;
      const db = new (Database as new (p: string) => any)(dbPath);
      try {
        const placeholders = droppedIds.map(() => "?").join(",");
        db.prepare(`DELETE FROM messages WHERE thread_id = ? AND message_id IN (${placeholders})`).run(sessionId, ...droppedIds);
        for (const t of ["messages_fts", "messages_fts_trigram"]) {
          try { db.prepare(`DELETE FROM ${t} WHERE thread_id = ? AND message_id IN (${placeholders})`).run(sessionId, ...droppedIds); } catch { /* sidecar may not exist on a cold db */ }
        }
      } finally { db.close(); }
    } catch { /* db unreadable / locked - best-effort */ }
  }
  invalidateCacheFor(sessionId);
  return true;
}

/** Replace one message's content in place - no new turn, no truncation. Powers
 *  the edit "Save" path (overwrite a user message without regenerating; following
 *  messages stay). Mutates the message dict in the latest checkpoint, re-persists
 *  (syncCheckpoint UPSERTs the archive row with the new content), then manually
 *  reindexes FTS for the id (syncCheckpoint only indexes on first archive, so an
 *  edit would otherwise leave stale search text). */
export async function replaceSessionMessage(
  sessionId: string,
  msgId: string,
  patch: { content: string },
): Promise<boolean> {
  if (!msgId) return false;
  let role = "";
  let createdAt = Date.now();
  let ftsContent: string | null = null;
  try {
    const { readLatestCheckpoint, persistCheckpoint, extractMessageContentForFts } = await import("@/agents/checkpoint/index.js");
    const { messageArchiveId, messageRole } = await import("@/agents/checkpoint/fts.js");
    const r = readLatestCheckpoint(sessionId);
    if (!r) return false;
    const cv = { ...((r.checkpoint?.channel_values) ?? {}) } as Record<string, unknown>;
    const msgs = Array.isArray(cv.messages) ? (cv.messages as any[]) : [];
    let found = false;
    const next = msgs.map((m) => {
      if (messageArchiveId(m) !== msgId) return m;
      found = true;
      role = messageRole(m);
      const kw = { ...(m?.kwargs ?? {}) };
      kw.content = applyContentEdit(kw.content, patch.content);
      createdAt = kw.createdAt ?? Date.now();
      return { ...m, kwargs: kw };
    });
    if (!found) return false;
    cv.messages = next;
    await persistCheckpoint(sessionId, cv, { source: "replaceMessage" });
    const mutated = next.find((m) => messageArchiveId(m) === msgId);
    ftsContent = extractMessageContentForFts(mutated) ?? null;
  } catch { /* checkpoint cold / unreadable - best-effort archive pass below */ }
  // FTS reindex: syncCheckpoint skipped it (row already archived), so delete the
  // stale text and insert the new content for both sidecars.
  if (ftsContent) {
    const dbPath = join(SESSIONS_DIR, sessionId, "checkpoints.db");
    if (existsSync(dbPath)) {
      try {
        const mod = await import("better-sqlite3");
        const Database = (mod as unknown as { default?: unknown }).default ?? mod;
        const db = new (Database as new (p: string) => any)(dbPath);
        try {
          for (const t of ["messages_fts", "messages_fts_trigram"]) {
            try { db.prepare(`DELETE FROM ${t} WHERE thread_id = ? AND message_id = ?`).run(sessionId, msgId); } catch { /* sidecar may not exist */ }
          }
          db.prepare("INSERT INTO messages_fts (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)").run(msgId, sessionId, role, createdAt, ftsContent);
          db.prepare("INSERT INTO messages_fts_trigram (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)").run(msgId, sessionId, role, createdAt, ftsContent);
        } finally { db.close(); }
      } catch { /* db unreadable / locked - best-effort */ }
    }
  }
  invalidateCacheFor(sessionId);
  return true;
}

/** Patch a message's content preserving non-text (image/file) blocks: a string
 *  content is replaced verbatim; an array keeps every non-text block and
 *  replaces the first text block (or appends one). */
function applyContentEdit(origContent: unknown, newText: string): unknown {
  if (Array.isArray(origContent)) {
    let textReplaced = false;
    const out = (origContent as any[]).map((b) => {
      if (b?.type === "text" && !textReplaced) { textReplaced = true; return { type: "text", text: newText }; }
      return b;
    });
    if (!textReplaced && newText) out.push({ type: "text", text: newText });
    return out;
  }
  return newText;
}