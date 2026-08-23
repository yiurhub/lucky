import { MAX_OUTPUT_SIZE, resolveMaxTokens } from "./limits.mjs";
import "./snapshot.mjs";
import { logFileOp } from "../session/operations-logger.mjs";
import "./message-history.mjs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import "fast-glob";
import "diff";
import { isBinaryFile } from "isbinaryfile";
//#region src/services/filesystem/io.ts
/** Read / write / find / list / diff / rollback against the user's working
*  tree. All paths resolve()ed up front so the agent's relative paths land
*  in the right place. The pre-write backup side-effect lives in
*  message-history.ts; this module calls `track` before writing. */
/** Read file: full text or line range. CC `FileReadTool` parity —
*  two-tier limit (256 KB pre-read, 25K-token post-read) with env var
*  override; binary files rejected with a size message. */
async function readFile$1(path, sessionId, opts) {
	const rp = resolve(path);
	let stat;
	try {
		stat = await (await import("node:fs/promises")).stat(rp);
	} catch {
		return "Not found: " + path;
	}
	if (stat.size > 262144) {
		const err = `Error: ${path} is too large (${stat.size} bytes > ${MAX_OUTPUT_SIZE} byte cap). Use offset and limit parameters to read specific portions, or search for specific content instead.`;
		logFileOp(sessionId, "read_oversize", `${path} ${stat.size}B`);
		return err;
	}
	let buf;
	try {
		buf = await readFile(rp);
	} catch {
		return "Not found: " + path;
	}
	if (await isBinaryFile(buf, buf.length)) return `Error: ${path} appears to be a binary file (${buf.length} bytes). Use a specialized skill (pdf, xlsx, etc.) for binary content.`;
	const text = buf.toString("utf-8");
	if (opts?.startLine !== void 0) {
		let all = text.split("\n");
		if (all.length > 0 && all[all.length - 1] === "") all.pop();
		const end = opts.lines ? opts.startLine + opts.lines : all.length;
		logFileOp(sessionId, "read_lines", `${path} L${opts.startLine}-${end}`);
		return {
			lines: all.slice(opts.startLine, end),
			hasMore: end < all.length,
			totalLines: all.length
		};
	}
	const maxTokens = resolveMaxTokens(opts?.tokens);
	const tokCount = await import("../../utils/token/count.mjs").then((m) => m.countTokens(text));
	if (tokCount > maxTokens) {
		const err = `Error: File content (${tokCount} tokens) exceeds maximum allowed tokens (${maxTokens}). Use offset and limit parameters to read specific portions of the file, or search for specific content instead of reading the whole file.`;
		logFileOp(sessionId, "read_overtokens", `${path} ${tokCount}t`);
		return err;
	}
	logFileOp(sessionId, "read", path);
	return text;
}
//#endregion
export { readFile$1 as readFile };
