import { __esmMin, __require } from "../../_virtual/_rolldown/runtime.mjs";
import { getLuckyDir } from "../config/defaults.mjs";
import { init_config } from "../config/index.mjs";
import { join } from "path";
import { existsSync, mkdirSync } from "fs";
import pino from "pino";
//#region src/utils/logger.ts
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
var prettyPrint, MAX_LOG_BYTES, MAX_LOG_GENERATIONS, _fileDest;
var init_logger = __esmMin((() => {
	init_config();
	prettyPrint = process.env.NODE_ENV !== "production";
	MAX_LOG_BYTES = 5242880;
	MAX_LOG_GENERATIONS = 3;
	process.setMaxListeners(50);
}));
//#endregion
init_logger();
export { logger as default, init_logger };
