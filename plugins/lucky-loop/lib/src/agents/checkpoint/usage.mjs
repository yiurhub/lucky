import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { getEffectiveModelConfig } from "../../services/providers/providers.mjs";
import { EVENTS, dispatch } from "../../services/bootstrap/events.mjs";
import { dirname, join } from "path";
import { existsSync, mkdirSync, readdirSync } from "fs";
import Database from "better-sqlite3";
//#region src/agents/checkpoint/usage.ts
/** Global usage store — hermes-parity: usage lives in ONE shared db
*  (`~/.lucky/usage.db`) outside the per-session checkpoints, so clearing or
*  deleting a session never wipes cumulative usage. A `usage_log` row is
*  written at EVERY model call (finalizeCallModel). `message_id` (the
*  assistant message id) is the PRIMARY KEY, so a re-write of the same
*  message dedups via `INSERT OR IGNORE`. `state_meta` marks the one-time
*  migration from the legacy per-session usage_log tables. Best-effort: a
*  write failure is swallowed so usage logging never blocks a turn.
*
*  Token semantics: LangChain's `usage_metadata.input_tokens` is TOTAL
*  (input + cache_read + cache_write) for both Anthropic and OpenAI, so we
*  store `input_token_semantics = 1` (TOTAL, cc-switch constant). Fresh input
*  (输入·未命中) is derived at aggregation: input − cache_read − cache_write. */
init_config();
/** Provider attribution for an aux usage row (best-effort — null when the
*  model is unknown or has no config). */
function getEffectiveProvider(model) {
	try {
		return getEffectiveModelConfig(model)?.provider ?? null;
	} catch {
		return null;
	}
}
const MIGRATED_KEY = "usage_log_migrated_v1";
const BASE_COLUMNS = "message_id, thread_id, created_at, total_tokens, input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, model";
const COLUMNS = `${BASE_COLUMNS}, provider, latency_ms, status_code, input_token_semantics, input_cost_usd, output_cost_usd, cache_read_cost_usd, cache_write_cost_usd, total_cost_usd, task`;
let dbPath = "";
let migrated = false;
function usageDbFile() {
	if (!dbPath) dbPath = join(getLuckyDir(), "usage.db");
	return dbPath;
}
/** Add columns that older usage.db files lack. `CREATE TABLE IF NOT EXISTS`
*  never adds columns to an existing table, so an existing db gets the new
*  columns via idempotent ALTER TABLE (checked against PRAGMA table_info). */
function ensureColumns(db) {
	const cols = new Set(db.prepare(`PRAGMA table_info(usage_log)`).all().map((c) => c.name));
	for (const [name, type] of [
		["provider", "TEXT"],
		["latency_ms", "INTEGER"],
		["status_code", "INTEGER"],
		["input_token_semantics", "INTEGER"],
		["input_cost_usd", "TEXT"],
		["output_cost_usd", "TEXT"],
		["cache_read_cost_usd", "TEXT"],
		["cache_write_cost_usd", "TEXT"],
		["total_cost_usd", "TEXT"],
		["task", "TEXT"]
	]) if (!cols.has(name)) db.exec(`ALTER TABLE usage_log ADD COLUMN ${name} ${type}`);
}
function open() {
	mkdirSync(dirname(usageDbFile()), { recursive: true });
	const db = new Database(usageDbFile());
	db.pragma("journal_mode = WAL");
	db.pragma("busy_timeout = 5000");
	db.exec(`CREATE TABLE IF NOT EXISTS usage_log (
    message_id TEXT NOT NULL PRIMARY KEY,
    thread_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    total_tokens INTEGER,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read INTEGER,
    cache_write INTEGER,
    reasoning_tokens INTEGER,
    model TEXT,
    provider TEXT,
    latency_ms INTEGER,
    status_code INTEGER,
    input_token_semantics INTEGER,
    input_cost_usd TEXT,
    output_cost_usd TEXT,
    cache_read_cost_usd TEXT,
    cache_write_cost_usd TEXT,
    total_cost_usd TEXT
  )`);
	ensureColumns(db);
	db.exec(`CREATE INDEX IF NOT EXISTS usage_log_thread_ts ON usage_log(thread_id, created_at)`);
	db.exec(`CREATE INDEX IF NOT EXISTS usage_log_created ON usage_log(created_at)`);
	db.exec(`CREATE TABLE IF NOT EXISTS state_meta (key TEXT PRIMARY KEY, value TEXT)`);
	return db;
}
/** One-time copy of the legacy per-session usage_log tables (pre-refactor
*  rows lived inside each session's checkpoints.db and died with it).
*  Idempotent: the marker is only set after a full pass, and INSERT OR
*  IGNORE dedups on re-run. Legacy rows carry only the base columns — the
*  new cost/provider/semantics columns stay NULL. */
function migrateOnce(db) {
	if (db.prepare("SELECT 1 FROM state_meta WHERE key=?").get(MIGRATED_KEY)) return;
	const insert = db.prepare(`INSERT OR IGNORE INTO usage_log (${BASE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
	const sessionsDir = join(getLuckyDir(), "sessions");
	try {
		for (const id of readdirSync(sessionsDir)) {
			const legacy = join(sessionsDir, id, "checkpoints.db");
			if (!existsSync(legacy)) continue;
			try {
				const ldb = new Database(legacy, { readonly: true });
				try {
					const rows = ldb.prepare(`SELECT ${BASE_COLUMNS} FROM usage_log`).all();
					for (const r of rows) insert.run(r.message_id, r.thread_id ?? id, r.created_at, r.total_tokens, r.input_tokens, r.output_tokens, r.cache_read, r.cache_write, r.reasoning_tokens, r.model);
				} finally {
					ldb.close();
				}
			} catch {}
		}
	} catch {}
	db.prepare("INSERT OR IGNORE INTO state_meta (key, value) VALUES (?, '1')").run(MIGRATED_KEY);
	migrated = true;
}
function withDb(fn) {
	let db;
	try {
		db = open();
		if (!migrated) migrateOnce(db);
		return fn(db);
	} catch {
		return;
	} finally {
		try {
			db?.close();
		} catch {}
	}
}
function writeUsageRow(threadId, row) {
	if (!threadId || !row.messageId) return;
	withDb((db) => {
		if (db.prepare(`INSERT OR IGNORE INTO usage_log (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.messageId, threadId, row.createdAt, row.totalTokens, row.inputTokens, row.outputTokens, row.cacheRead, row.cacheWrite, row.reasoningTokens, row.model, row.provider, row.latencyMs, row.statusCode, row.inputTokenSemantics, row.inputCostUsd, row.outputCostUsd, row.cacheReadCostUsd, row.cacheWriteCostUsd, row.totalCostUsd, row.task).changes > 0) dispatch(EVENTS.USAGE_RECORDED);
	});
}
/** Batch insert — prune-time backfill for legacy / missed rows. */
function writeUsageRows(rows) {
	if (!rows.length) return;
	withDb((db) => {
		const insert = db.prepare(`INSERT OR IGNORE INTO usage_log (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
		if (db.transaction((rs) => {
			let inserted = 0;
			for (const r of rs) inserted += insert.run(r.messageId, r.threadId, r.createdAt, r.totalTokens, r.inputTokens, r.outputTokens, r.cacheRead, r.cacheWrite, r.reasoningTokens, r.model, r.provider, r.latencyMs, r.statusCode, r.inputTokenSemantics, r.inputCostUsd, r.outputCostUsd, r.cacheReadCostUsd, r.cacheWriteCostUsd, r.totalCostUsd, r.task).changes;
			return inserted;
		})(rows) > 0) dispatch(EVENTS.USAGE_RECORDED);
	});
}
/** Record an AUXILIARY LLM call (compression summary / title / embedding —
*  Hermes `aux_accounting.py` `record_aux_usage(task=...)` parity). The aux
*  kind goes in the dedicated `task` column (Hermes `session_model_usage.task`)
*  so stats can split main-loop vs aux calls; the messageId stays the real
*  response id (deduped per call). Best-effort: a write failure is swallowed. */
function recordAuxUsage(threadId, kind, response, model) {
	try {
		const usage = response?.usage_metadata ?? {};
		const msgId = String(response?.id ?? `aux_${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
		const totalTok = typeof usage.total_tokens === "number" ? usage.total_tokens : (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0);
		writeUsageRow(threadId, {
			messageId: msgId,
			threadId,
			createdAt: Date.now(),
			totalTokens: totalTok,
			inputTokens: typeof usage.input_tokens === "number" ? usage.input_tokens : null,
			outputTokens: typeof usage.output_tokens === "number" ? usage.output_tokens : null,
			cacheRead: typeof usage.input_token_details?.cache_read === "number" ? usage.input_token_details.cache_read : null,
			cacheWrite: typeof usage.input_token_details?.cache_creation === "number" ? usage.input_token_details.cache_creation : null,
			reasoningTokens: null,
			model: model ?? null,
			provider: model ? getEffectiveProvider(model) : null,
			latencyMs: null,
			statusCode: 200,
			inputTokenSemantics: typeof usage.input_tokens === "number" ? 1 : null,
			inputCostUsd: null,
			outputCostUsd: null,
			cacheReadCostUsd: null,
			cacheWriteCostUsd: null,
			totalCostUsd: null,
			task: kind
		});
	} catch {}
}
//#endregion
export { recordAuxUsage, usageDbFile, writeUsageRow, writeUsageRows };
