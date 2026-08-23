import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
//#region src/services/filesystem/snapshot.ts
/** CC fileHistory backup layer (Claude-Code/src/utils/fileHistory.ts) —
*  ported. Backups live FLAT in `~/.lucky/file-history/<sessionId>/` under the
*  deterministic name `sha256(path).slice(0,16)@v<n>`; each version is a full
*  copy of the file at that point (copyFile, no content hashing — CC never
*  dedupes). A null backupFileName marks "file did not exist at this version". */
init_config();
/** CC getBackupFileName — deterministic path-hash + version. */
function getBackupFileName(filePath, version) {
	return `${createHash("sha256").update(filePath).digest("hex").slice(0, 16)}@v${version}`;
}
/** CC resolveBackupPath. */
function resolveBackupPath(backupFileName, sessionId) {
	return join(getLuckyDir(), "file-history", sessionId, backupFileName);
}
/** CC createBackup — stat first (ENOENT → null marker, so "source missing" is
*  distinct from "backup dir missing"), copyFile (lazy mkdir), chmod to
*  preserve the source's permissions. */
async function createBackup(filePath, version, sessionId) {
	const backupFileName = getBackupFileName(filePath, version);
	const backupPath = resolveBackupPath(backupFileName, sessionId);
	let srcStats;
	try {
		srcStats = await stat(filePath);
	} catch (e) {
		if (e.code === "ENOENT") return {
			backupFileName: null,
			version,
			backupTime: /* @__PURE__ */ new Date()
		};
		throw e;
	}
	try {
		await copyFile(filePath, backupPath);
	} catch (e) {
		if (e.code !== "ENOENT") throw e;
		await mkdir(dirname(backupPath), { recursive: true });
		await copyFile(filePath, backupPath);
	}
	await chmod(backupPath, srcStats.mode);
	return {
		backupFileName,
		version,
		backupTime: /* @__PURE__ */ new Date()
	};
}
/** CC checkOriginFileChanged — stat comparison (mode/size/mtimeMs) with a
*  content-compare fallback. One exists / one missing → changed; both missing →
*  unchanged; original older than the backup → unchanged (mtime optimization). */
async function checkOriginFileChanged(originalFile, backupFileName, sessionId, originalStatsHint) {
	const backupPath = resolveBackupPath(backupFileName, sessionId);
	let originalStats = originalStatsHint ?? null;
	if (!originalStats) try {
		originalStats = await stat(originalFile);
	} catch (e) {
		if (e.code === "ENOENT") return true;
	}
	let backupStats = null;
	try {
		backupStats = await stat(backupPath);
	} catch (e) {
		if (e.code === "ENOENT") return true;
	}
	if (originalStats === null !== (backupStats === null)) return true;
	if (originalStats === null || backupStats === null) return false;
	if (originalStats.mode !== backupStats.mode || originalStats.size !== backupStats.size) return true;
	if (originalStats.mtimeMs < backupStats.mtimeMs) return false;
	try {
		const { readFile } = await import("node:fs/promises");
		const [originalContent, backupContent] = await Promise.all([readFile(originalFile, "utf-8"), readFile(backupPath, "utf-8")]);
		return originalContent !== backupContent;
	} catch {
		return true;
	}
}
/** Remove the entire file-history tree for a session. Called on session
*  deletion. No-op when the session never wrote anything. */
async function removeSessionFileHistory(sessionId) {
	const dir = join(getLuckyDir(), "file-history", sessionId);
	try {
		await rm(dir, {
			recursive: true,
			force: true
		});
	} catch {}
}
//#endregion
export { checkOriginFileChanged, createBackup, getBackupFileName, removeSessionFileHistory, resolveBackupPath };
