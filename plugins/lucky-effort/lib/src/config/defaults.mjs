import { __esmMin } from "../../_virtual/_rolldown/runtime.mjs";
import { join } from "path";
import { homedir } from "os";
//#region src/config/defaults.ts
/** The single source of truth for default values — hermes `DEFAULT_CONFIG`
*  equivalent. Defaults used to be scattered across Zod `.default()` calls in
*  `schemas.ts` (the "hardcoded/low" state); they now live here as one explicit,
*  documented object. Zod validates; this provides.
*
*  A factory (not a const) because `memory.dataDir` is path-dependent
*  (`~/.lucky/workspaces/memory`); each call returns a fresh object callers can
*  mutate freely (hermes deep-copies `DEFAULT_CONFIG` for the same reason). */
/** Root of the on-disk user store (`~/.lucky/`). Defined here (not `index.ts`)
*  so `createDefaultConfig` can derive the one path-dependent default. */
function getLuckyDir() {
	return LUCKY_DIR;
}
var LUCKY_DIR;
var init_defaults = __esmMin((() => {
	LUCKY_DIR = join(homedir(), ".lucky");
}));
//#endregion
init_defaults();
export { getLuckyDir, init_defaults };
