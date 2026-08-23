import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { VALID_MODES } from "./types.mjs";
import { join } from "path";
import { existsSync, readFileSync, renameSync, statSync, watchFile, writeFileSync } from "fs";
//#region src/utils/permissions/store.ts
/** Permission store — sync mtime-cached singleton over
*  ~/.lucky/permissions.json. Atomic rename-bak write + watchFile hot-reload.
*  Mirrors config/index.ts so the sync approval gate reads in-memory without
*  per-call file I/O. */
init_config();
const PERMISSIONS_PATH = join(getLuckyDir(), "permissions.json");
const PERMISSIONS_BAK = PERMISSIONS_PATH + ".bak";
const EMPTY_LAYERS = () => ({
	policy: [],
	user: [],
	project: [],
	local: [],
	session: []
});
let layers = EMPTY_LAYERS();
let mode = "default";
let permCachedMtime = 0;
let permWatcherStarted = false;
/** Coerce a parsed blob into a clean PermissionLayers, dropping malformed rules
*  so a hand-edit typo can't crash the approval gate. */
function normalizeLayers(raw) {
	const pick = (k) => {
		const arr = raw?.[k];
		if (!Array.isArray(arr)) return [];
		return arr.filter((r) => !!r && typeof r.toolName === "string" && (r.behavior === "allow" || r.behavior === "deny"));
	};
	return {
		policy: pick("policy"),
		user: pick("user"),
		project: pick("project"),
		local: pick("local"),
		session: pick("session")
	};
}
function startPermissionWatcher() {
	if (permWatcherStarted || !existsSync(PERMISSIONS_PATH)) return;
	permWatcherStarted = true;
	watchFile(PERMISSIONS_PATH, { interval: 2e3 }, () => {
		try {
			reload();
		} catch {}
	});
}
/** Sync reload with mtime cache — re-reads the file only when its mtime
*  changes, then refreshes both the rule layers and the persisted mode. */
function reload() {
	if (!existsSync(PERMISSIONS_PATH)) {
		layers = EMPTY_LAYERS();
		mode = "default";
		permCachedMtime = 0;
		return;
	}
	const mtime = statSync(PERMISSIONS_PATH).mtimeMs;
	if (mtime === permCachedMtime) return;
	try {
		const raw = JSON.parse(readFileSync(PERMISSIONS_PATH, "utf-8"));
		layers = normalizeLayers(raw);
		mode = VALID_MODES.includes(raw.mode) ? raw.mode : "default";
		permCachedMtime = mtime;
	} catch {}
	startPermissionWatcher();
}
/** Sync load with mtime cache — returns the in-memory layers singleton
*  (config.loadConfig parity). */
function loadPermissions() {
	reload();
	return layers;
}
/** Atomic write (rename → .bak → write) preserving whichever of layers/mode
*  the caller didn't touch, then update the in-memory cache + mtime. */
function writeRaw(nextLayers, nextMode) {
	if (existsSync(PERMISSIONS_PATH)) try {
		renameSync(PERMISSIONS_PATH, PERMISSIONS_BAK);
	} catch {}
	writeFileSync(PERMISSIONS_PATH, JSON.stringify({
		mode: nextMode,
		...nextLayers
	}, null, 2));
	layers = nextLayers;
	mode = nextMode;
	permCachedMtime = statSync(PERMISSIONS_PATH).mtimeMs;
	startPermissionWatcher();
}
/** Swap the rule layers, keeping the current mode. Mirrors config.writeConfig. */
function writePermissions(perms) {
	writeRaw(perms, mode);
}
/** CC PermissionUpdate setMode parity: persist the new mode, keeping the rules. */
function writePermissionMode(next) {
	writeRaw(layers, next);
}
//#endregion
export { loadPermissions, writePermissionMode, writePermissions };
