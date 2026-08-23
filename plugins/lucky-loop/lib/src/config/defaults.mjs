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
function createDefaultConfig() {
	return {
		configVersion: 1,
		models: { providers: {} },
		api: { port: 14521 },
		/** Empty `primary` = "not chosen yet"; the agent layer treats this as
		*  "no default, prompt the user". */
		defaults: {
			model: {
				primary: "",
				fallback: []
			},
			tts: { primary: "" }
		},
		/** Legacy declarative session→persona mirror; the authoritative binding
		*  lives in `sessions/<id>/session.json` (read by `getSessionPersona`). */
		personas: [],
		interaction: {
			approval: { surface: "window" },
			ask: { surface: "window" }
		},
		fileCheckpointingEnabled: true,
		checkpoints: {
			enabled: false,
			maxSnapshots: 20,
			maxTotalSizeMb: 500,
			maxFileSizeMb: 10,
			autoPrune: true,
			retentionDays: 7,
			minIntervalHours: 24
		},
		compaction: {
			keepRecentTokens: 2e3,
			summaryMaxTokens: 500,
			toolOutputTrimChars: 500,
			threshold: .5,
			blobExternalizeBytes: 4e3,
			cooldownSeconds: 60,
			ineffectiveTripThreshold: 2,
			fallbackStreakTripThreshold: 2
		},
		mcpServers: {},
		skill: {
			autoLearn: false,
			minToolCalls: 5
		}
	};
}
var LUCKY_DIR;
var init_defaults = __esmMin((() => {
	LUCKY_DIR = join(homedir(), ".lucky");
}));
//#endregion
init_defaults();
export { createDefaultConfig, getLuckyDir, init_defaults };
