import "./blobs.mjs";
import { cachedByMtimes } from "../bootstrap/cache.mjs";
import { SESSIONS_DIR } from "./config.mjs";
import { decodeCheckpoint, init_codec } from "../../agents/checkpoint/codec.mjs";
import "../../agents/checkpoint/index.mjs";
import { buildToolCallIndexPublic, normalizeMessage } from "./normalize.mjs";
import { join } from "path";
import { existsSync } from "fs";
//#region src/services/session/messages.ts
/** Checkpoint + archive readers. Read SQLite directly so the renderer can
*  hydrate large transcripts without LangGraph re-constituting the full
*  state graph in memory. mtime-cached via cache.ts. */
init_codec();
/** Read the full conversation from the LATEST checkpoint for the given session.
*  Source of truth for SessionDetail view. Post-compaction messages are gone here;
*  use `loadAllHistoricalMessages` for compaction-immutable totals. */
async function loadFullMessages(sessionId) {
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
async function readLatestCheckpointRaw(dbPath, threadId) {
	const mod = await import("better-sqlite3");
	const db = new (mod.default ?? mod)(dbPath, { readonly: true });
	try {
		const row = db.prepare(`SELECT checkpoint FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL ORDER BY created_at DESC LIMIT 1`).get(threadId);
		if (!row) return [];
		let cp;
		try {
			cp = decodeCheckpoint(row.checkpoint);
		} catch {
			return [];
		}
		const raw = cp?.channel_values?.messages;
		return Array.isArray(raw) ? raw : [];
	} finally {
		db.close();
	}
}
/** Single-row reader for the latest checkpoint's `channel_values.messages`.
*  Used by the live SessionDetail view (current state, post any compaction). */
async function readLatestCheckpointMessagesFromSqlite(dbPath, threadId) {
	const messages = await readLatestCheckpointRaw(dbPath, threadId);
	if (messages.length === 0) return [];
	const toolCallIndex = buildToolCallIndexPublic(messages);
	const fallback = Date.now();
	return messages.map((raw) => normalizeMessage(raw, fallback, toolCallIndex));
}
//#endregion
export { loadFullMessages };
