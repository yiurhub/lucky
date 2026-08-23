import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { join } from "path";
import pino from "pino";
//#region src/services/session/operations-logger.ts
init_config();
/** Per-session file-operation audit log. One pino instance per session,
*  cached for the process lifetime. The pino-roll transport runs in a
*  worker thread and writes line-delimited JSON to
*  ~/.lucky/file-history/<sid>/operations.jsonl, rotating at 10 MB or
*  daily, keeping 5 generations. Pino-roll replaces the previous hand-rolled
*  appendFileSync rotation; sonic-boom gives non-blocking streaming writes.
*  Lost-on-exit caveat: worker transports flush on a tick, so the last few
*  records before process exit may not land on disk — acceptable for an
*  audit log of LLM file ops. */
const cache = /* @__PURE__ */ new Map();
function loggerFor(sessionId) {
	const existing = cache.get(sessionId);
	if (existing) return existing;
	const log = pino({
		name: "lucky:ops",
		base: { sessionId },
		timestamp: pino.stdTimeFunctions.isoTime
	}, pino.transport({
		target: "pino-roll",
		options: {
			file: join(getLuckyDir(), "file-history", sessionId, "operations.jsonl"),
			size: "10m",
			frequency: "daily",
			limit: { count: 5 },
			mkdir: true
		}
	}));
	cache.set(sessionId, log);
	return log;
}
function logFileOp(sessionId, op, path, size) {
	loggerFor(sessionId).info({
		op,
		path,
		size: size ?? 0
	}, "file_op");
}
//#endregion
export { logFileOp };
