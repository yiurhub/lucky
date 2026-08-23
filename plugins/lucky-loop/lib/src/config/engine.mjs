import { __esmMin } from "../../_virtual/_rolldown/runtime.mjs";
import { basename, dirname, join } from "path";
import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readdirSync, renameSync, statSync, writeFileSync } from "fs";
//#region src/config/engine.ts
/** Pure config-engine helpers — architecture port of `hermes_cli/config.py`.
*  No filesystem-state coupling, no I/O except the atomic-write / corrupt-backup
*  primitives at the bottom. Everything else is a pure transformation so the
*  loader (`index.ts`) composes them and stays readable. Paths are encoded as
*  control-char-joined strings (SEP) so they can live in a `Set` — array
*  identity would break membership checks. */
/** Recursive deep merge — port of hermes `_deep_merge` (config.py:6264).
*  `overlay` wins; both-object recurses (so overriding `tts.primary` keeps
*  the default `model.primary` intact); a `null` overlay of an object base is
*  ignored (an empty JSON section parses to null — don't let it clobber the
*  default object); `undefined` keys are skipped. */
function deepMerge(base, overlay) {
	const out = { ...base };
	for (const key of Object.keys(overlay)) {
		const ov = overlay[key];
		if (ov === void 0) continue;
		const bv = out[key];
		const ovObj = ov !== null && typeof ov === "object" && !Array.isArray(ov);
		const bvObj = bv !== null && typeof bv === "object" && !Array.isArray(bv);
		if (ovObj && bvObj) out[key] = deepMerge(bv, ov);
		else if (ov === null && bvObj) continue;
		else out[key] = ov;
	}
	return out;
}
/** Recursively expand `${VAR}` in string values against `env` (config.py:6315).
*  Unresolved references are kept verbatim so callers can detect them. */
function expandEnvVars(obj, env = process.env) {
	if (typeof obj === "string") return obj.replace(ENV_REF_RE, (m, name) => {
		const v = env[name];
		return v === void 0 ? m : v;
	});
	if (Array.isArray(obj)) return obj.map((x) => expandEnvVars(x, env));
	if (obj !== null && typeof obj === "object") {
		const out = {};
		for (const k of Object.keys(obj)) out[k] = expandEnvVars(obj[k], env);
		return out;
	}
	return obj;
}
/** Map every `${VAR}` referenced in the tree to its current process.env value
*  (config.py:6335). Stored with the cached config so a cache hit can detect
*  that the expansion was made against a *different* environment (late `.env`
*  load, in-process key rotation) — mtime/size alone can't see either. */
function envRefSnapshot(obj, snap = {}) {
	if (typeof obj === "string") for (const m of obj.matchAll(ENV_REF_RE)) snap[m[1]] = process.env[m[1]];
	else if (Array.isArray(obj)) for (const x of obj) envRefSnapshot(x, snap);
	else if (obj !== null && typeof obj === "object") for (const k of Object.keys(obj)) envRefSnapshot(obj[k], snap);
	return snap;
}
/** Coerce a stored `configVersion` to a non-negative int (config.py:5181).
*  bool→0, NaN/garbage/missing→0. */
function coerceConfigVersion(v) {
	if (typeof v === "boolean") return 0;
	const n = Number(v);
	return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
}
/** Atomic JSON write: write a temp file, fsync, rename over the target
*  (config.py:6736). A crash leaves either the old or the new file, never a
*  half-written one — strictly safer than the old rename→.bak→write. */
function atomicWriteJson(path, data) {
	const tmp = `${path}.tmp.${process.pid}`;
	writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
	let fd;
	try {
		fd = openSync(tmp, "r");
		fsyncSync(fd);
	} catch {} finally {
		if (fd !== void 0) try {
			closeSync(fd);
		} catch {}
	}
	renameSync(tmp, path);
}
/** Snapshot a corrupt config file to `<path>.corrupt.<YYYYMMDDHHMMSS>.bak`
*  (config.py:42). Dedups by byte size so a process restart that clears the
*  in-memory warn cache doesn't pile up duplicates. Returns the backup path,
*  or `null` when nothing was written (absent/empty/already-backed-up/any
*  error). Best-effort — config loading is never blocked by backup problems. */
function backupCorruptConfig(path, now) {
	try {
		if (!existsSync(path)) return null;
		const st = statSync(path);
		if (st.size === 0) return null;
		const dir = dirname(path);
		const prefix = `${basename(path)}.corrupt.`;
		for (const f of readdirSync(dir)) if (f.startsWith(prefix) && f.endsWith(".bak")) try {
			if (statSync(join(dir, f)).size === st.size) return null;
		} catch {}
		const ts = new Date(now).toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
		const bak = join(dir, `${prefix}${ts}.bak`);
		copyFileSync(path, bak);
		return bak;
	} catch {
		return null;
	}
}
var ENV_REF_RE;
var init_engine = __esmMin((() => {
	ENV_REF_RE = /\$\{([^}]+)\}/g;
}));
//#endregion
init_engine();
export { atomicWriteJson, backupCorruptConfig, coerceConfigVersion, deepMerge, envRefSnapshot, expandEnvVars, init_engine };
