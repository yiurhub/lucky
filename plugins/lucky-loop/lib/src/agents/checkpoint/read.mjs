import { dbPath, decodeCheckpoint, init_codec } from "./codec.mjs";
import { existsSync } from "fs";
import Database from "better-sqlite3";
//#region src/agents/checkpoint/read.ts
/** Read-only access to the per-thread checkpoint db. Standalone — the
*  loop never goes through the LangGraph graph; it pulls state directly
*  from these helpers. */
init_codec();
/** Decode the latest checkpoint row for a thread into `{checkpoint, metadata,
*  checkpoint_id}`. `checkpoint.channel_values` holds the full live state
*  (messages incl. the system prompt, phase, errors, metadata). Returns
*  undefined when the thread has no row yet (cold start). */
function readLatestCheckpoint(threadId) {
	if (!existsSync(dbPath(threadId))) return void 0;
	const db = new Database(dbPath(threadId), { readonly: true });
	try {
		const row = db.prepare("SELECT checkpoint_id, checkpoint, metadata FROM checkpoints WHERE thread_id=? ORDER BY created_at DESC LIMIT 1").get(threadId);
		if (!row) return void 0;
		return {
			checkpoint: decodeCheckpoint(row.checkpoint),
			metadata: JSON.parse(row.metadata),
			checkpoint_id: row.checkpoint_id
		};
	} catch {
		return;
	} finally {
		db.close();
	}
}
//#endregion
export { readLatestCheckpoint };
