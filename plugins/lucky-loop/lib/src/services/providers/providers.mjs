import { init_schemas } from "../../config/schemas.mjs";
import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config, loadConfig } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import { join } from "path";
import { existsSync, readFileSync, statSync, watchFile } from "fs";
//#region src/services/providers/providers.ts
/**
* Provider store + models.dev catalog.
*
* Two read sources merged at access time:
*   - `loadConfig().models.providers` (config.json seed, read-only)
*   - `~/.lucky/providers.json` (user-managed via this service)
*
* Accessors (`getEffectiveProviders`, `getEffectiveProvider`,
* `getEffectiveModelConfig`) merge on every call; the local store is
* cached and invalidated on file change. Catalog (models.dev) is fetched
* fresh per request — no cache.
*
* Writes go to providers.json only. config.json is never touched here.
*/
init_config();
init_schemas();
init_logger();
const log = logger("providers");
const STORE_FILE = join(getLuckyDir(), "providers.json");
let cache = null;
let cachedMtime = 0;
let watcherStarted = false;
/** Read ~/.lucky/providers.json. Missing file → empty store. Corrupt file
*  → log + return empty (we do NOT overwrite to avoid clobbering the user's
*  salvageable content). Hot-reload: re-read on mtime change. */
function loadLocalStore() {
	if (!existsSync(STORE_FILE)) return { providers: {} };
	let mtime = 0;
	try {
		mtime = statSync(STORE_FILE).mtimeMs;
	} catch {}
	if (cache && mtime && mtime === cachedMtime) return cache;
	try {
		const parsed = { providers: JSON.parse(readFileSync(STORE_FILE, "utf-8"))?.providers ?? {} };
		cache = parsed;
		cachedMtime = mtime;
		startWatcher();
		return parsed;
	} catch (e) {
		log.warn({ err: e?.message ?? String(e) }, "providers.json corrupt — using empty store");
		cache = { providers: {} };
		cachedMtime = mtime;
		return cache;
	}
}
/** Force next loadLocalStore() to re-read disk. Called after writes. */
function invalidate() {
	cache = null;
	cachedMtime = 0;
}
function startWatcher() {
	if (watcherStarted) return;
	if (!existsSync(STORE_FILE)) return;
	watcherStarted = true;
	watchFile(STORE_FILE, { interval: 2e3 }, () => {
		invalidate();
		loadLocalStore();
	});
}
/** Merged view: config.json seeds + providers.json overrides (latter wins).
*  Per-provider source flag tells the UI which rows are editable. */
function getEffectiveProviders() {
	const seed = loadConfig().models?.providers ?? {};
	const local = loadLocalStore().providers;
	const out = {};
	for (const [name, p] of Object.entries(seed)) out[name] = {
		...p,
		source: "seed"
	};
	for (const [name, localP] of Object.entries(local)) {
		const seedP = out[name];
		if (!seedP) out[name] = {
			...localP,
			source: "local"
		};
		else {
			const seedModelsById = new Map(seedP.models.map((m) => [m.id, m]));
			const mergedModels = localP.models.length > 0 ? localP.models.map((m) => seedModelsById.get(m.id) ? {
				...seedModelsById.get(m.id),
				...m
			} : m) : seedP.models;
			out[name] = {
				...seedP,
				...localP,
				models: mergedModels,
				source: "seed"
			};
		}
	}
	return out;
}
function getEffectiveProvider(name) {
	return getEffectiveProviders()[name];
}
function getEffectiveModelConfig(modelId) {
	const parts = modelId.split("/");
	const providerKey = parts.length === 2 ? parts[0] : null;
	const modelKey = parts.length === 2 ? parts[1] : modelId;
	const providers = providerKey ? { [providerKey]: getEffectiveProviders()[providerKey] } : getEffectiveProviders();
	for (const [name, p] of Object.entries(providers)) {
		if (!p) continue;
		const m = p.models.find((x) => x.id === modelKey);
		if (m) return {
			provider: name,
			model: m,
			source: p.source
		};
	}
}
//#endregion
export { getEffectiveModelConfig, getEffectiveProvider, getEffectiveProviders, loadLocalStore };
