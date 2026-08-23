import { stat } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
//#region src/services/checkpoints/git.ts
const execFileAsync = promisify(execFile);
let _gitExe;
let _gitAvailable;
/** Resolve an absolute git.exe path — env override first, then standard
*  Git-for-Windows install roots — falling back to `git` for PATH lookup.
*  Cached after first call. An explicit path sidesteps MSYS PATH mangling
*  when the whole process tree was spawned from Git Bash (a node `env`
*  override would carry POSIX-style PATH entries CreateProcess can't use). */
async function resolveGit() {
	if (_gitExe !== void 0) return _gitExe;
	const candidates = [];
	const override = process.env.LUCKY_GIT_PATH;
	if (override) candidates.push(override);
	const roots = /* @__PURE__ */ new Set([
		process.env.ProgramFiles ?? "C:\\Program Files",
		process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
		process.env.LOCALAPPDATA ?? ""
	]);
	for (const root of roots) {
		if (!root) continue;
		candidates.push(join(root, "Git", "cmd", "git.exe"));
		candidates.push(join(root, "Git", "bin", "git.exe"));
		candidates.push(join(root, "Git", "mingw64", "bin", "git.exe"));
	}
	for (const p of candidates) try {
		if ((await stat(p)).isFile()) {
			_gitExe = p.replace(/\\/g, "/");
			return _gitExe;
		}
	} catch {}
	_gitExe = "";
	return "git";
}
/** Whether a usable git executable exists. One `--version` probe, cached. */
async function gitAvailable() {
	if (_gitAvailable !== void 0) return _gitAvailable;
	try {
		await execFileAsync(await resolveGit(), ["--version"], {
			env: isolatedGitEnv(),
			cwd: process.cwd(),
			windowsHide: true,
			timeout: 1e4
		});
		_gitAvailable = true;
	} catch {
		_gitAvailable = false;
	}
	return _gitAvailable;
}
/** Per-call git timeout in ms — env LUCKY_CHECKPOINT_TIMEOUT (seconds),
*  clamped 10–60, default 30. */
function checkpointTimeoutMs() {
	const raw = Number(process.env.LUCKY_CHECKPOINT_TIMEOUT);
	if (!Number.isFinite(raw)) return 3e4;
	return Math.min(60, Math.max(10, raw)) * 1e3;
}
/** Windows path → the forward-slash form git expects. */
function toGitPath(p) {
	return p.replace(/\\/g, "/");
}
/** git-appropriate null device. `nul` on Windows — Node's `os.devNull` is the
*  NT-namespace form `\\.\nul`, which git cannot open as a config file. */
function gitNullDevice() {
	return process.platform === "win32" ? "nul" : "/dev/null";
}
function isolatedGitEnv() {
	const env = { ...process.env };
	env.GIT_CONFIG_GLOBAL = gitNullDevice();
	env.GIT_CONFIG_SYSTEM = gitNullDevice();
	env.GIT_CONFIG_NOSYSTEM = "1";
	for (const k of [
		"GIT_DIR",
		"GIT_WORK_TREE",
		"GIT_INDEX_FILE",
		"GIT_NAMESPACE",
		"GIT_ALTERNATE_OBJECT_DIRECTORIES"
	]) delete env[k];
	return env;
}
/** Env that pins git at the shared store. Config isolation points the user's
*  global+system gitconfig at the null device so a signing config or
*  credential helper can never break a snapshot or pop a prompt mid-run. */
function gitEnv(gitDir, workTree, indexFile) {
	const env = isolatedGitEnv();
	env.GIT_DIR = toGitPath(gitDir);
	env.GIT_WORK_TREE = toGitPath(workTree);
	if (indexFile) env.GIT_INDEX_FILE = toGitPath(indexFile);
	return env;
}
async function runGit(args, opts) {
	const exe = await resolveGit();
	const env = opts.bare ? isolatedGitEnv() : gitEnv(opts.gitDir, opts.workTree, opts.indexFile);
	try {
		const r = await execFileAsync(exe, args, {
			env,
			cwd: (opts.cwd ?? opts.workTree).replace(/\\/g, "/"),
			windowsHide: true,
			timeout: opts.timeoutMs ?? checkpointTimeoutMs()
		});
		return {
			ok: true,
			stdout: r.stdout.toString().trim(),
			stderr: r.stderr.toString().trim(),
			code: 0
		};
	} catch (e) {
		const err = e;
		return {
			ok: err.code === 0,
			stdout: String(err.stdout ?? "").trim(),
			stderr: String(err.stderr ?? err.message ?? "").trim(),
			code: typeof err.code === "number" ? err.code : null
		};
	}
}
//#endregion
export { checkpointTimeoutMs, gitAvailable, gitEnv, resolveGit, runGit, toGitPath };
