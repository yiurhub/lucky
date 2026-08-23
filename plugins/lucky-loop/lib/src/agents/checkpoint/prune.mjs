import { decodeCheckpoint, encodeCheckpoint, init_codec } from "./codec.mjs";
import { init_schema, openDb } from "./schema.mjs";
import { writeUsageRows } from "./usage.mjs";
//#region src/agents/checkpoint/prune.ts
init_schema();
init_codec();
function pruneOldCheckpoints(threadId, keepRecent = 1) {
	const db = openDb(threadId);
	try {
		const bytesBefore = db.prepare("SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()").get().b;
		const rows = db.prepare(`SELECT rowid, checkpoint_id, checkpoint, created_at FROM checkpoints
       WHERE thread_id = ? AND checkpoint IS NOT NULL
       ORDER BY created_at ASC`).all(threadId);
		const keepIds = new Set(db.prepare(`SELECT checkpoint_id FROM checkpoints WHERE thread_id = ? AND checkpoint IS NOT NULL
         ORDER BY created_at DESC LIMIT ?`).all(threadId, keepRecent).map((r) => r.checkpoint_id));
		const deleteRow = db.prepare(`DELETE FROM checkpoints WHERE rowid = ?`);
		const deleteOrphanWrites = db.prepare(`DELETE FROM writes WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`);
		const usageToMigrate = [];
		let prunedRows = 0;
		let usageRows = 0;
		let prunedWrites = 0;
		db.transaction(() => {
			for (const row of rows) {
				if (keepIds.has(row.checkpoint_id)) continue;
				let cp;
				try {
					cp = decodeCheckpoint(row.checkpoint);
				} catch {
					cp = null;
				}
				if (cp) {
					const rawMsgs = cp?.channel_values?.messages;
					const messages = Array.isArray(rawMsgs) ? rawMsgs : [];
					for (const m of messages) {
						const um = m?.usage_metadata ?? m?.kwargs?.usage_metadata;
						if (!um) continue;
						const id = m?.kwargs?.id ?? m?.kwargs?.additional_kwargs?.id;
						if (typeof id !== "string" || !id) continue;
						const details = um.output_token_details ?? {};
						const reasoningTokens = typeof details.reasoning_tokens === "number" ? details.reasoning_tokens : typeof details.reasoning === "number" ? details.reasoning : null;
						const model = m?.response_metadata?.model_name ?? m?.kwargs?.response_metadata?.model_name ?? null;
						usageToMigrate.push({
							messageId: id,
							threadId,
							createdAt: row.created_at,
							totalTokens: um.total_tokens ?? null,
							inputTokens: um.input_tokens ?? null,
							outputTokens: um.output_tokens ?? null,
							cacheRead: um.input_token_details?.cache_read ?? null,
							cacheWrite: um.input_token_details?.cache_creation ?? null,
							reasoningTokens,
							model: typeof model === "string" && model ? model : null,
							provider: null,
							latencyMs: null,
							statusCode: null,
							inputTokenSemantics: typeof um.input_tokens === "number" ? 1 : null,
							inputCostUsd: null,
							outputCostUsd: null,
							cacheReadCostUsd: null,
							cacheWriteCostUsd: null,
							totalCostUsd: null,
							task: null
						});
						usageRows++;
					}
				}
				deleteRow.run(row.rowid);
				const w = deleteOrphanWrites.run(threadId, "", row.checkpoint_id);
				prunedWrites += w.changes;
				prunedRows++;
			}
		})();
		writeUsageRows(usageToMigrate);
		for (const cid of keepIds) {
			const r = db.prepare("SELECT checkpoint FROM checkpoints WHERE thread_id=? AND checkpoint_id=?").get(threadId, cid);
			if (r && !Buffer.isBuffer(r.checkpoint)) try {
				db.prepare("UPDATE checkpoints SET checkpoint=? WHERE thread_id=? AND checkpoint_id=?").run(encodeCheckpoint(decodeCheckpoint(r.checkpoint)), threadId, cid);
			} catch {}
		}
		db.prepare(`DELETE FROM writes WHERE thread_id = ? AND checkpoint_id NOT IN (SELECT checkpoint_id FROM checkpoints WHERE thread_id = ?)`).run(threadId, threadId);
		try {
			db.pragma("wal_checkpoint(TRUNCATE)");
		} catch {}
		const bytesAfter = db.prepare("SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()").get().b;
		return {
			threadId,
			totalRows: rows.length,
			prunedRows,
			prunedWrites,
			usageRows,
			bytesBefore,
			bytesAfter
		};
	} finally {
		db.close();
	}
}
//#endregion
export { pruneOldCheckpoints };
