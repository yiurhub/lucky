import { __esmMin } from "../../_virtual/_rolldown/runtime.mjs";
import { LuckyConfigSchema, init_schemas } from "./schemas.mjs";
import { createDefaultConfig, getLuckyDir, init_defaults } from "./defaults.mjs";
import { atomicWriteJson, backupCorruptConfig, deepMerge, envRefSnapshot, expandEnvVars, init_engine } from "./engine.mjs";
import { init_migrations, runMigrations } from "./migrations.mjs";
import { init_env } from "./env.mjs";
import { join } from "path";
import { existsSync, mkdirSync, readFileSync, statSync, watchFile } from "fs";
//#region src/config/index.ts
/**
* Config loader/orchestrator — hermes config-engine port (load + save pipelines).
*
*  Load:  defaults → migrate → deep-merge → validate → `${VAR}` expand →
*         mtime+env-snapshot cache → last-known-good fallback.
*  Save:  preserve `${VAR}` templates → strip default-valued keys → atomic write.
*
*  Defaults come from `createDefaultConfig()` (`defaults.ts`); Zod (`schemas.ts`)
*  only validates. `config` stays a reassignable `let` singleton that plugins
*  read live, and every public symbol keeps its existing signature.
*/
function ensureLuckyDir() {
	if (!existsSync(getLuckyDir())) mkdirSync(getLuckyDir(), { recursive: true });
}
function notifyConfigListeners(cfg) {
	for (const fn of configListeners) fn(cfg);
}
function startConfigWatcher() {
	if (watcherStarted) return;
	ensureLuckyDir();
	if (!existsSync(CONFIG_PATH)) return;
	watcherStarted = true;
	watchFile(CONFIG_PATH, { interval: 2e3 }, () => {
		try {
			notifyConfigListeners(loadConfig());
		} catch {}
	});
}
/** Read signature (mtimeMs+size), or null when config.json is absent. */
function readSig() {
	try {
		const st = statSync(CONFIG_PATH);
		return `${st.mtimeMs}:${st.size}`;
	} catch {
		return null;
	}
}
/** Has any env var referenced by the cached snapshot drifted since load?
*  Catches a late `.env` load or in-process key rotation that mtime/size can't
*  see — the file is unchanged, but its `${VAR}` values would resolve
*  differently, so the cache must miss and re-expand. */
function envSnapshotChanged(snap) {
	for (const k of Object.keys(snap)) if (process.env[k] !== snap[k]) return true;
	return false;
}
/** Commit a freshly-loaded config: remember last-known-good, cache the
*  signature + env-ref snapshot (taken from the unexpanded validated tree so
*  the refs are still present), start the watcher. */
function commit(validated, expanded, sig) {
	lastKnownGood = expanded;
	config = expanded;
	cachedSig = sig;
	cachedEnvSnap = envRefSnapshot(validated);
	if (sig) warnedSigs.delete(sig);
	startConfigWatcher();
}
/** Best-effort recovery when the on-disk config can't be parsed/validated:
*  back the broken file up, warn once per signature, then serve the
*  last-known-good (running process) or fresh defaults (cold start). Hermes
*  self-heals rather than blocking boot; the user's file is never clobbered. */
function recoverFromParseFailure(sig, phase) {
	const bak = backupCorruptConfig(CONFIG_PATH, Date.now());
	if (!warnedSigs.has(sig)) {
		warnedSigs.add(sig);
		const how = lastKnownGood ? "serving last-known-good config in-memory" : "serving defaults — fix or restore config.json and it reloads";
		console.error(`[Config] config.json failed ${phase}; ${bak ? `backed up to ${bak}` : "could not back up"} — ${how}.`);
	}
	const serve = lastKnownGood ?? expandEnvVars(LuckyConfigSchema.parse(createDefaultConfig()));
	config = serve;
	return serve;
}
/** Load config with mtime+env-snapshot hot reload. First run seeds a complete,
*  discoverable config.json; a corrupt file falls back to last-known-good or
*  defaults. Never writes back except the first-run seed (documented invariant
*  — the old bug re-wrote user edits with merged defaults on every load). */
function loadConfig() {
	ensureLuckyDir();
	const sig = readSig();
	if (config && sig && cachedSig === sig && cachedEnvSnap && !envSnapshotChanged(cachedEnvSnap)) return config;
	if (sig === null) {
		const seed = createDefaultConfig();
		atomicWriteJson(CONFIG_PATH, seed);
		const validated = LuckyConfigSchema.parse(seed);
		const expanded = expandEnvVars(validated);
		commit(validated, expanded, readSig());
		return expanded;
	}
	const rawText = readFileSync(CONFIG_PATH, "utf-8");
	let raw;
	try {
		raw = JSON.parse(rawText);
	} catch (err) {
		return recoverFromParseFailure(sig, `JSON parse (${err.message})`);
	}
	try {
		const migrated = { ...raw };
		runMigrations(migrated);
		const merged = deepMerge(createDefaultConfig(), migrated);
		const validated = LuckyConfigSchema.parse(merged);
		const expanded = expandEnvVars(validated);
		commit(validated, expanded, sig);
		return expanded;
	} catch (err) {
		return recoverFromParseFailure(sig, `validation (${err.message})`);
	}
}
/** Resolve the persona id bound to a session. Reads the per-session
*  `session.json` written by `setSessionPersona` (services/persona.ts) — the
*  source of truth; `config.personas[]` is only a legacy declarative mirror. */
function getSessionPersona(sessionId) {
	const sessionFile = join(getLuckyDir(), "sessions", sessionId, "session.json");
	if (!existsSync(sessionFile)) return "lucky";
	try {
		return JSON.parse(readFileSync(sessionFile, "utf-8")).persona || "lucky";
	} catch {
		return "lucky";
	}
}
var CONFIG_PATH, config, cachedSig, cachedEnvSnap, lastKnownGood, warnedSigs, watcherStarted, configListeners;
var init_config = __esmMin((() => {
	init_schemas();
	init_defaults();
	init_engine();
	init_migrations();
	init_env();
	CONFIG_PATH = join(getLuckyDir(), "config.json");
	config = null;
	cachedSig = null;
	cachedEnvSnap = null;
	lastKnownGood = null;
	warnedSigs = /* @__PURE__ */ new Set();
	watcherStarted = false;
	configListeners = [];
}));
//#endregion
init_defaults();
init_engine();
init_env();
init_config();
export { config, ensureLuckyDir, getLuckyDir, getSessionPersona, init_config, loadConfig };
