import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config, loadConfig } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import { countTokens } from "../../utils/token/count.mjs";
import { decodeCheckpoint, init_codec } from "../checkpoint/codec.mjs";
import { readLatestCheckpoint } from "../checkpoint/read.mjs";
import { persistCheckpoint } from "../checkpoint/write.mjs";
import "../checkpoint/index.mjs";
import { extractText, rebuildMessage } from "../graph/types.mjs";
import { stripCompactionMarkers } from "../graph/sanitize.mjs";
import { estimateTokens } from "../graph/cache.mjs";
import { SUMMARY_END_MARKER, compactionThresholdTokens } from "../core/compression-constants.mjs";
import { buildStaticFallbackSummary, compactMessages } from "../graph/compact.mjs";
import "../graph/index.mjs";
import { sanitizeContentBlocks } from "../core/message-filter.mjs";
import { createLLM } from "../factory/llm.mjs";
import { getCompactPrompt } from "../core/prompt.mjs";
import { reattachFiles } from "../query/compact.mjs";
import { HumanMessage } from "@langchain/core/messages";
import { join } from "path";
import { existsSync } from "fs";
//#region src/agents/coordinator/compact.ts
/** Manual `/compact` + archive fallback, converging on `compactMessages`
*  from the graph module. Pre-turn auto-compaction lives in the turn loop
*  (`query/preflight.ts` — Hermes preflight parity) — the old fixed-85%
*  gateway hygiene was deleted: it compacted the PERSISTED checkpoint one
*  turn behind the in-memory state the loop actually runs on. */
init_logger();
init_config();
init_codec();
const log = logger("agent");
/** Read raw BaseMessage[] from the archive SQLite — used when the checkpoint
*  is empty (e.g. after prune) but the archive has history. */
async function readArchiveMessages(sessionId) {
	const dbPath = join(getLuckyDir(), "sessions", sessionId, "checkpoints.db");
	if (!existsSync(dbPath)) return [];
	const mod = await import("better-sqlite3");
	const db = new (mod.default ?? mod)(dbPath, { readonly: true });
	try {
		const rows = db.prepare(`SELECT message FROM messages WHERE thread_id = ? ORDER BY rowid ASC`).all(sessionId);
		const raws = [];
		for (const r of rows) try {
			raws.push(decodeCheckpoint(r.message));
		} catch {}
		return raws;
	} catch {
		return [];
	} finally {
		db.close();
	}
}
/** Manual /compact: acquire the same in-process compression lock the auto
*  path uses, run the LLM-summariser, persist the new checkpoint, and clear
*  any cooldown so the auto path can compact again on the next overflow.
*  `slashText` (e.g. "/compact focus on tests") is appended to the compacted
*  list before persist — CC appends the slash-command messages to
*  `messagesToKeep` so the transcript keeps the user's command line. */
async function compactSession(sessionId, prompt, onChunk, slashText) {
	const { compressionLock } = await import("../core/compression-lock.mjs");
	const { clearCooldown: _clearCooldown, clearFailureCooldown } = await import("../core/compression-state.mjs");
	const lockHandle = await compressionLock.acquire(sessionId);
	try {
		try {
			clearFailureCooldown(sessionId);
			const cv = readLatestCheckpoint(sessionId)?.checkpoint?.channel_values ?? {};
			let msgs = Array.isArray(cv.messages) ? cv.messages.map(rebuildMessage).filter((m) => m !== null) : [];
			if (msgs.length < 4) {
				const archive = (await readArchiveMessages(sessionId)).map(rebuildMessage).filter((m) => m !== null);
				if (archive.length >= 4) msgs = archive;
				else return {
					text: "Not enough messages to compact.",
					before: msgs.length,
					after: msgs.length
				};
			}
			const llm = await createLLM(false, sessionId);
			const modelInfo = llm?.boundModel ?? llm?.model ?? llm;
			const window = modelInfo?.model?.contextWindow ?? modelInfo?.contextWindow ?? 0;
			const maxOut = modelInfo?.model?.maxOutputTokens ?? modelInfo?.maxOutputTokens ?? 0;
			const previousSummary = msgs.find((m) => m.id === "__compaction_summary__") ? stripCompactionMarkers(extractText(msgs.find((m) => m.id === "__compaction_summary__").content || "")) : void 0;
			onChunk?.({
				type: "progress",
				ratio: 0
			});
			onChunk?.({
				type: "progress",
				ratio: .1
			});
			onChunk?.({
				type: "progress",
				ratio: .2
			});
			const llmStartedAt = Date.now();
			const rampMs = 8e3;
			const tick = setInterval(() => {
				const elapsed = Date.now() - llmStartedAt;
				onChunk?.({
					type: "progress",
					ratio: Math.min(.9, .2 + elapsed / rampMs * .7)
				});
			}, 200);
			let compacted;
			try {
				const { repairMessageSequence } = await import("../core/message-filter.mjs");
				const { invokeWithPTLRetry } = await import("../core/compact-ptl.mjs");
				const invoke = (m) => invokeWithPTLRetry(m, (mm) => llm.invoke(sanitizeContentBlocks(repairMessageSequence(mm))));
				const ccfg = loadConfig().compaction;
				compacted = await compactMessages(msgs, getCompactPrompt(prompt, previousSummary), invoke, {
					thresholdTokens: compactionThresholdTokens(window, maxOut, ccfg.threshold),
					contextWindow: window,
					summaryMaxTokens: ccfg.summaryMaxTokens,
					toolOutputTrimChars: ccfg.toolOutputTrimChars,
					tokenCount: countTokens,
					force: true
				});
			} finally {
				clearInterval(tick);
			}
			onChunk?.({
				type: "progress",
				ratio: .95
			});
			if (!compacted) {
				const ccfg = loadConfig().compaction;
				const tail = keepRecentByTokens(msgs, ccfg.keepRecentTokens);
				compacted = [new HumanMessage({
					content: `${buildStaticFallbackSummary(msgs)}\n\n${SUMMARY_END_MARKER}`,
					id: "__compaction_summary__",
					additional_kwargs: {
						kind: "compaction_summary",
						before: msgs.length,
						after: tail.length + 1,
						summarized: msgs.length - tail.length
					}
				}), ...tail];
			}
			const withSlash = slashText ? [...compacted, new HumanMessage({
				content: slashText,
				id: crypto.randomUUID(),
				additional_kwargs: { createdAt: Date.now() }
			})] : compacted;
			const finalMessages = await reattachFiles(sessionId, withSlash);
			await persistCheckpoint(sessionId, {
				...cv,
				messages: finalMessages,
				errors: []
			}, { source: "compactSession" });
			_clearCooldown(sessionId);
			onChunk?.({
				type: "progress",
				ratio: 1
			});
			log.info({
				sessionId,
				before: msgs.length,
				after: finalMessages.length
			}, "Session compacted");
			return {
				text: `Compacted. ${msgs.length} → ${finalMessages.length} messages`,
				before: msgs.length,
				after: finalMessages.length
			};
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			log.error({
				sessionId,
				err: msg
			}, "compactSession failed");
			return {
				text: `Compaction failed: ${msg}`,
				before: 0,
				after: 0
			};
		}
	} finally {
		lockHandle.release();
	}
}
/** Token-budgeted recent tail — mirrors `query/compact.ts`'s
*  `keepRecentByTokensLocal` so the static-fallback path keeps the same recent
*  slice the auto path keeps. */
function keepRecentByTokens(msgs, tokenBudget) {
	return estimateTokens(msgs) <= tokenBudget ? msgs : msgs.slice(Math.floor(msgs.length / 2));
}
//#endregion
export { compactSession, readArchiveMessages };
