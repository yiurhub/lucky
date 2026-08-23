import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { invalidate } from "../bootstrap/cache.mjs";
import { SessionConfigSchema } from "./types.mjs";
import { join, resolve } from "path";
import { existsSync } from "fs";
import { homedir } from "os";
import { access, mkdir, readFile, writeFile } from "fs/promises";
//#region src/services/session/config.ts
/** Session lifecycle: create / read / list / delete / reset / set-model.
*  Owns the session.json on-disk shape; stat reads go through cache.ts.
*  Best-effort throughout — agent checkpoints / file-history may be cold. */
init_config();
const SESSIONS_DIR = join(getLuckyDir(), "sessions");
const sessionDir = (id) => join(SESSIONS_DIR, id);
const configFile = (id) => join(sessionDir(id), "session.json");
async function ensureDir() {
	if (!existsSync(SESSIONS_DIR)) await mkdir(SESSIONS_DIR, { recursive: true });
}
/** Idempotent: a re-create returns the existing config without clobbering createdAt. */
async function createSession(sessionId, persona, model, cwd) {
	const existing = await getSession(sessionId);
	if (existing) {
		invalidateCacheFor(existing.config.id);
		return existing.config;
	}
	await ensureDir();
	const sid = sessionId || crypto.randomUUID();
	const now = Date.now();
	await mkdir(sessionDir(sid), { recursive: true });
	const resolvedCwd = cwd ? await resolveSessionCwd(cwd) : void 0;
	const config = SessionConfigSchema.parse({
		id: sid,
		persona: persona || "lucky",
		model: model || "",
		...resolvedCwd ? { cwd: resolvedCwd } : {},
		createdAt: now,
		updatedAt: now
	});
	await writeFile(configFile(sid), JSON.stringify(config, null, 2));
	return config;
}
/** Read the session's pinned working directory, or undefined when the session
*  has none (tools then fall back to process.cwd()). */
async function getSessionCwd(sessionId) {
	return (await getSession(sessionId))?.config.cwd;
}
/** Resolve a user-supplied cwd to an absolute, existing directory — `~`
*  expanded, invalid/missing dirs rejected. Returns undefined when unusable. */
async function resolveSessionCwd(input) {
	const expanded = input.startsWith("~") ? join(homedir(), input.slice(1)) : input;
	const abs = resolve(expanded);
	try {
		await access(abs);
		return abs;
	} catch {
		return;
	}
}
/** Merge a partial update into session.json (read-modify-write). Best-effort;
*  returns false if the session id is unknown. Drives the turn in-flight /
*  resume-pending markers used by restart hot-recovery. */
async function patchSession(sessionId, patch) {
	const s = await getSession(sessionId);
	if (!s) return false;
	const next = {
		...s.config,
		...patch,
		updatedAt: Date.now()
	};
	await writeFile(configFile(sessionId), JSON.stringify(next, null, 2));
	invalidateCacheFor(sessionId);
	return true;
}
/** Mark a turn as in-flight (called at turn start; cleared on clean finalize).
*  A marker left behind at hydrate time means the previous turn was killed or
*  crashed mid-flight. */
async function markTurnInFlight(sessionId, reason) {
	return patchSession(sessionId, {
		inFlightTurn: {
			startedAt: Date.now(),
			...reason ? { reason } : {}
		},
		resumePending: void 0
	});
}
/** Mark a turn interrupted in-process (aborted). Sets `resumePending` so the
*  next hydrate injects the recovery note. */
async function markTurnInterrupted(sessionId, reason) {
	return patchSession(sessionId, {
		resumePending: {
			since: Date.now(),
			...reason ? { reason } : {}
		},
		inFlightTurn: void 0
	});
}
/** Clear both turn markers (clean finalize, or after hydrate has consumed them). */
async function clearTurnMarkers(sessionId) {
	return patchSession(sessionId, {
		inFlightTurn: void 0,
		resumePending: void 0
	});
}
async function getSession(id) {
	try {
		const raw = await readFile(configFile(id), "utf-8");
		return { config: SessionConfigSchema.parse(JSON.parse(raw)) };
	} catch {
		return null;
	}
}
/** Drop every per-session cache key so the next reader hits disk and re-reads
*  the now-empty checkpoint store (called by delete/reset/removeMessage). */
function invalidateCacheFor(id) {
	invalidate(`full:${id}`);
	invalidate(`hist:${id}`);
	invalidate(`stats:${id}:h`);
	invalidate(`stats:${id}:n`);
	invalidate(`archive:${id}:i`);
	invalidate(`archive:${id}:n`);
}
//#endregion
export { SESSIONS_DIR, clearTurnMarkers, configFile, createSession, getSession, getSessionCwd, invalidateCacheFor, markTurnInFlight, markTurnInterrupted, patchSession, sessionDir };
