import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config, loadConfig } from "../../config/index.mjs";
import { checkOriginFileChanged, createBackup } from "./snapshot.mjs";
import "../session/operations-logger.mjs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import "diff";
//#region src/services/filesystem/message-history.ts
/** CC fileHistory state machine (Claude-Code/src/utils/fileHistory.ts) —
*  ported, with CC's in-memory + sessionStorage state persisted as a per-session
*  snapshots.json (lucky is a server; there is no sessionStorage). State shape
*  mirrors CC's FileHistoryState exactly: one snapshot per user message records
*  every tracked file's {backupFileName, version, backupTime}; rewind restores
*  the recorded versions (or deletes files whose recorded marker is null). */
init_config();
/** CC `MAX_SNAPSHOTS` parity — keep the last 100 per-message snapshots. */
const MAX_SNAPSHOTS = 100;
/** CC getOriginalCwd parity — the server's boot cwd anchors relative tracking
*  keys (maybeShortenFilePath / maybeExpandFilePath). */
const SESSION_CWD = process.cwd();
function isEnvTruthy(v) {
	return v !== void 0 && ![
		"",
		"0",
		"false",
		"no",
		"off"
	].includes(v.trim().toLowerCase());
}
/** CC `fileCheckpointingEnabled` parity — on unless config disables it or
*  LUCKY_DISABLE_FILE_CHECKPOINTING is set. */
function isEnabled() {
	return (loadConfig().fileCheckpointingEnabled ?? true) !== false && !isEnvTruthy(process.env.LUCKY_DISABLE_FILE_CHECKPOINTING);
}
async function stateFile(sessionId) {
	return join(getLuckyDir(), "file-history", sessionId, "snapshots.json");
}
/** State accessor for the io.ts CLI listing (backup names → paths). */
async function loadState(sessionId) {
	try {
		const raw = JSON.parse(await readFile(await stateFile(sessionId), "utf-8"));
		return {
			snapshots: Array.isArray(raw.snapshots) ? raw.snapshots : [],
			trackedFiles: Array.isArray(raw.trackedFiles) ? raw.trackedFiles : [],
			snapshotSequence: typeof raw.snapshotSequence === "number" ? raw.snapshotSequence : 0
		};
	} catch {
		return {
			snapshots: [],
			trackedFiles: [],
			snapshotSequence: 0
		};
	}
}
async function saveState(sessionId, state) {
	const f = await stateFile(sessionId);
	await mkdir(join(f, ".."), { recursive: true });
	await writeFile(f, JSON.stringify(state));
}
/** CC maybeExpandFilePath. */
function maybeExpandFilePath(filePath) {
	if (isAbsolute(filePath)) return filePath;
	return join(SESSION_CWD, filePath);
}
function isENOENT(e) {
	return e.code === "ENOENT";
}
/** CC fileHistoryMakeSnapshot — called at turn start (run.ts, with the human
*  message id). Backs up every tracked file that changed since its latest
*  backup (next version; ENOENT → null marker), then commits a new snapshot;
*  the ring keeps the last MAX_SNAPSHOTS. Best-effort, never throws. */
async function makeSnapshot(sessionId, messageId) {
	if (!isEnabled()) return;
	try {
		const state = await loadState(sessionId);
		const trackedFileBackups = {};
		const mostRecentSnapshot = state.snapshots.at(-1);
		if (mostRecentSnapshot) await Promise.all(Array.from(state.trackedFiles, async (trackingPath) => {
			try {
				const filePath = maybeExpandFilePath(trackingPath);
				const latestBackup = mostRecentSnapshot.trackedFileBackups[trackingPath];
				const nextVersion = latestBackup ? latestBackup.version + 1 : 1;
				let fileStats;
				try {
					fileStats = await stat(filePath);
				} catch (e) {
					if (!isENOENT(e)) throw e;
				}
				if (!fileStats) {
					trackedFileBackups[trackingPath] = {
						backupFileName: null,
						version: nextVersion,
						backupTime: /* @__PURE__ */ new Date()
					};
					return;
				}
				if (latestBackup && latestBackup.backupFileName !== null && !await checkOriginFileChanged(filePath, latestBackup.backupFileName, sessionId, fileStats)) {
					trackedFileBackups[trackingPath] = latestBackup;
					return;
				}
				trackedFileBackups[trackingPath] = await createBackup(filePath, nextVersion, sessionId);
			} catch {}
		}));
		const lastSnapshot = state.snapshots.at(-1);
		if (lastSnapshot) for (const trackingPath of state.trackedFiles) {
			if (trackingPath in trackedFileBackups) continue;
			const inherited = lastSnapshot.trackedFileBackups[trackingPath];
			if (inherited) trackedFileBackups[trackingPath] = inherited;
		}
		const newSnapshot = {
			messageId,
			trackedFileBackups,
			timestamp: /* @__PURE__ */ new Date()
		};
		const allSnapshots = [...state.snapshots, newSnapshot];
		await saveState(sessionId, {
			...state,
			snapshots: allSnapshots.length > MAX_SNAPSHOTS ? allSnapshots.slice(-100) : allSnapshots,
			snapshotSequence: (state.snapshotSequence ?? 0) + 1
		});
	} catch {}
}
//#endregion
export { isEnabled, loadState, makeSnapshot };
