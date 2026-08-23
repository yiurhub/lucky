import { __esmMin } from "../../../_virtual/_rolldown/runtime.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import { SESSIONS_DIR, encodeCheckpoint, extractMessageContentForFts, init_codec } from "./codec.mjs";
import { init_schema, openDb } from "./schema.mjs";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import "better-sqlite3";
import { createHash } from "crypto";
//#region src/agents/checkpoint/fts.ts
/** FTS sync + cold-recall search. The message archive keeps every message
*  in full (deduped by id, deflated, never pruned); FTS gets text-bearing
*  ones for cold search. */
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
function archiveIdOf(m, role) {
	const explicit = m?.kwargs?.id ?? m?.id;
	if (typeof explicit === "string" && explicit) return explicit;
	if (role === "tool") {
		const tcid = m?.kwargs?.tool_call_id ?? m?.tool_call_id;
		if (typeof tcid === "string" && tcid) return `tool:${tcid}`;
	}
	const createdAt = m?.kwargs?.additional_kwargs?.createdAt ?? m?.additional_kwargs?.createdAt ?? 0;
	const content = extractMessageContentForFts(m) ?? "";
	if (!createdAt && !content) return void 0;
	return `auto:${createdAt}:${createHash("sha1").update(content).digest("hex").slice(0, 16)}`;
}
/** Normalise a message's role to the short canonical form syncCheckpoint writes
*  to the archive `role` column (used by FTS role-filter search). */
function messageRole(m) {
	const rawRole = String(Array.isArray(m?.id) ? m.id[m.id.length - 1] : m?.type ?? "unknown").toLowerCase();
	return ROLE_ALIAS[rawRole] ?? rawRole;
}
/** Resolve a message's archive id (role-aware) - the canonical key under which
*  `syncCheckpoint` archived it. Shared by truncate/replace so they delete or
*  update the exact archive row + FTS entry syncCheckpoint wrote, using the
*  same id-derivation rules (explicit id, else `tool:<tcid>`, else synthetic). */
function messageArchiveId(m) {
	return archiveIdOf(m, messageRole(m));
}
/** Sync a checkpoint's messages into the permanent `messages` archive and the
*  FTS index in one pass. Called on every put; best-effort, so a failure
*  never blocks the run. */
function syncCheckpoint(threadId, checkpointPayload) {
	try {
		const rawMsgs = checkpointPayload?.channel_values?.messages;
		const messages = Array.isArray(rawMsgs) ? rawMsgs : [];
		if (messages.length === 0) return;
		const dir = join(SESSIONS_DIR, threadId);
		if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
		const db = openDb(threadId);
		try {
			const ftsInsert = db.prepare("INSERT INTO messages_fts (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)");
			const ftsInsertTri = db.prepare("INSERT INTO messages_fts_trigram (message_id, thread_id, role, created_at, content) VALUES (?, ?, ?, ?, ?)");
			const archiveExists = db.prepare("SELECT 1 FROM messages WHERE message_id = ? LIMIT 1");
			const archiveUpsert = db.prepare(`INSERT INTO messages (message_id, thread_id, role, message, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(message_id) DO UPDATE SET message=excluded.message, role=excluded.role, created_at=excluded.created_at`);
			db.transaction(() => {
				for (const m of messages) {
					const rawRole = String(Array.isArray(m?.id) ? m.id[m.id.length - 1] : m?.type ?? "unknown").toLowerCase();
					const role = ROLE_ALIAS[rawRole] ?? rawRole;
					if (role === "system") continue;
					const id = archiveIdOf(m, role);
					if (!id) continue;
					const createdAt = m?.kwargs?.additional_kwargs?.createdAt ?? m?.additional_kwargs?.createdAt ?? Date.now();
					const isNew = !archiveExists.get(id);
					archiveUpsert.run(id, threadId, role, encodeCheckpoint(m), createdAt);
					if (!isNew || role === "aimessagechunk") continue;
					const content = extractMessageContentForFts(m);
					if (content) {
						ftsInsert.run(id, threadId, role, createdAt, content);
						ftsInsertTri.run(id, threadId, role, createdAt, content);
					}
				}
			})();
		} finally {
			db.close();
		}
	} catch (e) {
		log.warn({
			threadId,
			err: e.message
		}, "checkpoint sync failed");
	}
}
var log, ROLE_ALIAS;
var init_fts = __esmMin((() => {
	init_logger();
	init_codec();
	init_schema();
	log = logger("checkpoint");
	ROLE_ALIAS = {
		humanmessage: "human",
		aimessage: "ai",
		toolmessage: "tool",
		systemmessage: "system"
	};
}));
//#endregion
init_fts();
export { archiveIdOf, init_fts, messageArchiveId, messageRole, syncCheckpoint };
