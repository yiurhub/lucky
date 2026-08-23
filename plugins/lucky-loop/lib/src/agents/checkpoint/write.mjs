import { init_config, loadConfig } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import { externalizeStateMessages } from "../../services/session/blobs.mjs";
import { SESSIONS_DIR, encodeCheckpoint, init_codec } from "./codec.mjs";
import { init_schema, openDb } from "./schema.mjs";
import { init_fts, syncCheckpoint } from "./fts.mjs";
import { pruneOldCheckpoints } from "./prune.mjs";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
//#region src/agents/checkpoint/write.ts
init_logger();
init_codec();
init_schema();
init_fts();
init_config();
const log = logger("checkpoint");
/** Write a fresh checkpoint row for a thread from a raw `channel_values` map:
*  externalise oversized blobs, INSERT (replacing the lineage), prune old rows,
*  and sync the message archive + FTS. */
async function persistCheckpoint(threadId, channelValues, metadata = {}) {
	try {
		const dir = join(SESSIONS_DIR, threadId);
		if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
		let cv = channelValues;
		const messages = channelValues?.messages;
		if (Array.isArray(messages) && messages.length > 0) try {
			const threshold = loadConfig().compaction.blobExternalizeBytes;
			const ext = await externalizeStateMessages(threadId, messages, threshold);
			if (ext.changed) cv = {
				...channelValues,
				messages: ext.messages
			};
		} catch {}
		const checkpointId = `cp_${Date.now()}`;
		const blob = {
			id: checkpointId,
			parent_checkpoint_id: null,
			channel_values: cv
		};
		const db = openDb(threadId);
		try {
			db.prepare(`INSERT OR REPLACE INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata, created_at) VALUES (?, '', ?, NULL, ?, ?, unixepoch()*1000)`).run(threadId, checkpointId, encodeCheckpoint(blob), JSON.stringify({
				...metadata,
				step: metadata.step ?? 0,
				source: metadata.source ?? "loop"
			}));
		} finally {
			db.close();
		}
		try {
			pruneOldCheckpoints(threadId);
		} catch {}
		syncCheckpoint(threadId, blob);
	} catch (e) {
		log.warn({
			threadId,
			err: e.message
		}, "persistCheckpoint failed");
	}
}
//#endregion
export { persistCheckpoint };
