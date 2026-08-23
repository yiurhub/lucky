import { __esmMin } from "../../../_virtual/_rolldown/runtime.mjs";
import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { join } from "path";
import { deflateSync, inflateSync } from "node:zlib";
//#region src/agents/checkpoint/codec.ts
/** Codec + path helpers for the per-thread checkpoint SQLite file.
*  Compression is an internal storage detail; the column name and its
*  LangGraph semantics are unchanged. Legacy rows written as plain JSON
*  text still decode (Buffer inflated, string parsed as-is) — no migration. */
function dbPath(threadId) {
	return join(SESSIONS_DIR, threadId, "checkpoints.db");
}
function encodeCheckpoint(obj) {
	return deflateSync(Buffer.from(JSON.stringify(obj), "utf8"), { level: 9 });
}
function decodeCheckpoint(v) {
	if (v == null) return void 0;
	return JSON.parse(Buffer.isBuffer(v) ? inflateSync(v).toString("utf8") : String(v));
}
/** Strip LangChain content shapes (string | array | array of blocks) to
*  plain text for FTS indexing. Inlined here to avoid a cycle with
*  sessions.ts (sessions → checkpoint → sessions). */
function extractMessageContentForFts(m) {
	const c = m?.kwargs?.content ?? m?.content;
	if (typeof c === "string") return c;
	if (Array.isArray(c)) return c.map((p) => {
		if (typeof p === "string") return p;
		if (p?.type === "text") return p.text ?? "";
		return "";
	}).join("");
	return "";
}
var SESSIONS_DIR;
var init_codec = __esmMin((() => {
	init_config();
	SESSIONS_DIR = join(getLuckyDir(), "sessions");
}));
//#endregion
init_codec();
export { SESSIONS_DIR, dbPath, decodeCheckpoint, encodeCheckpoint, extractMessageContentForFts, init_codec };
