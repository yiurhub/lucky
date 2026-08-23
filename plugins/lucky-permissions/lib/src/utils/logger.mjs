import { __require } from "../../_virtual/_rolldown/runtime.mjs";
import { getLuckyDir } from "../config/defaults.mjs";
import "../config/index.mjs";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";
import pino from "pino";
//#region src/utils/logger.ts
const prettyPrint = process.env.NODE_ENV !== "production";
/** Hermes parity: ALL process logs go to ~/.lucky/logs/process.log, never to
*  stdout — stdout is reserved for user-facing output (Ink render, wizard,
*  CLI results). Otherwise logs interleave with Ink's TTY output and corrupt
*  the screen. Set LUCKY_LOG_STDOUT=1 to force stdout (debugging only).
*
*  Rotation: on each process start, if process.log exceeds 5 MB it rotates to
*  process.1.log (keep 3 generations). Bounded growth, no pino-roll worker. */
const MAX_LOG_BYTES = 5242880;
const MAX_LOG_GENERATIONS = 3;
let _fileDest;
function logFileDest() {
	if (_fileDest) return _fileDest;
	try {
		const dir = join(getLuckyDir(), "logs");
		if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
		const path = join(dir, "process.log");
		try {
			const { statSync, renameSync, truncateSync } = __require("fs");
			if (existsSync(path)) {
				if (statSync(path).size > MAX_LOG_BYTES) {
					for (let i = MAX_LOG_GENERATIONS; i >= 1; i--) {
						const from = i === 1 ? path : `${path}.${i - 1}`;
						const to = `${path}.${i}`;
						if (existsSync(from)) try {
							renameSync(from, to);
						} catch {}
					}
					truncateSync(path);
				}
			}
		} catch {}
		_fileDest = pino.destination(path);
		return _fileDest;
	} catch {
		return;
	}
}
function logger(name) {
	const level = process.env.LUCKY_LOG_LEVEL ?? "warn";
	const workerFile = process.env.LUCKY_WORKER_LOG_FILE;
	if (workerFile) try {
		return pino({
			name: `lucky:${name}`,
			level
		}, pino.destination(workerFile));
	} catch {}
	if (process.env.LUCKY_LOG_STDOUT === "1") return pino({
		name: `lucky:${name}`,
		level,
		transport: prettyPrint ? {
			target: "pino-pretty",
			options: {
				colorize: true,
				translateTime: "SYS:standard"
			}
		} : void 0
	});
	const dest = logFileDest();
	if (dest) return pino({
		name: `lucky:${name}`,
		level
	}, dest);
	return pino({
		name: `lucky:${name}`,
		level
	});
}
process.setMaxListeners(50);
//#endregion
export { logger as default };
