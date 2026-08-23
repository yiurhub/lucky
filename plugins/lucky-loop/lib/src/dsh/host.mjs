import logger, { init_logger } from "../utils/logger.mjs";
import "node:path";
import "node:fs";
import "@deepseek-ai/dsh-app-boot";
import "@deepseek-ai/dsh-cmdline";
import "@deepseek-ai/dsh-home-paths";
//#region src/dsh/host.ts
init_logger();
logger("dsh");
/** Whether the embedded dsh host finished booting (cheap sync check for callers
*  that must not await — e.g. the event tap on the chat hot path). */
function isDshHostReady() {
	return dshHostState.ready;
}
/** Synchronous state for API reads — updated by startDshHostAndUpdate. */
let dshHostState = {
	ready: false,
	port: null,
	version: null
};
/** Get the dsh context after boot. Throws if host not started. */
async function getDshContext() {
	throw new Error("dsh host not started — call startDshHost() first");
}
//#endregion
export { getDshContext, isDshHostReady };
