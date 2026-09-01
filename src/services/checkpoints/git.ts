// Thin git-plumbing runner for the checkpoint shadow store. `execFile` only
// (no shell — Windows paths survive untouched), with GIT_* env isolation so
// the user's real gitconfig / index / repo state never leak into the store.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
}

export interface RunGitOptions {
  gitDir: string;
  workTree: string;
  indexFile?: string;
  timeoutMs?: number;
  /** Non-zero exit codes that are expected; `ok` still means exit code 0
   *  (e.g. `diff-index --quiet` exits 1 when there ARE changes). */
  allowedCodes?: ReadonlySet<number>;
  /** init-style commands must NOT set GIT_DIR/GIT_WORK_TREE — `git init
   *  --bare` rejects them. Only the config-isolation vars are applied. */
  bare?: boolean;
  cwd?: string;
}

let _gitExe: string | undefined;
let _gitAvailable: boolean | undefined;

/** Resolve an absolute git.exe path — env override first, then standard
 *  Git-for-Windows install roots — falling back to `git` for PATH lookup.
 *  Cached after first call. An explicit path sidesteps MSYS PATH mangling
 *  when the whole process tree was spawned from Git Bash (a node `env`
 *  override would carry POSIX-style PATH entries CreateProcess can't use). */
export async function resolveGit(): Promise<string> {
  if (_gitExe !== undefined) return _gitExe;
  const candidates: string[] = [];
  const override = process.env.LUCKY_GIT_PATH;
  if (override) candidates.push(override);
  const roots = new Set([
    process.env.ProgramFiles ?? 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    process.env.LOCALAPPDATA ?? '',
  ]);
  for (const root of roots) {
    if (!root) continue;
    candidates.push(join(root, 'Git', 'cmd', 'git.exe'));
    candidates.push(join(root, 'Git', 'bin', 'git.exe'));
    candidates.push(join(root, 'Git', 'mingw64', 'bin', 'git.exe'));
  }
  for (const p of candidates) {
    try {
      if ((await stat(p)).isFile()) {
        _gitExe = p.replace(/\\/g, '/');
        return _gitExe;
      }
    } catch {
      /* keep probing */
    }
  }
  _gitExe = '';
  return 'git';
}

/** Whether a usable git executable exists. One `--version` probe, cached. */
export async function gitAvailable(): Promise<boolean> {
  if (_gitAvailable !== undefined) return _gitAvailable;
  try {
    await execFileAsync(await resolveGit(), ['--version'], {
      env: isolatedGitEnv(),
      cwd: process.cwd(),
      windowsHide: true,
      timeout: 10_000,
    });
    _gitAvailable = true;
  } catch {
    _gitAvailable = false;
  }
  return _gitAvailable;
}

/** Per-call git timeout in ms — env LUCKY_CHECKPOINT_TIMEOUT (seconds),
 *  clamped 10–60, default 30. */
export function checkpointTimeoutMs(): number {
  const raw = Number(process.env.LUCKY_CHECKPOINT_TIMEOUT);
  if (!Number.isFinite(raw)) return 30_000;
  return Math.min(60, Math.max(10, raw)) * 1000;
}

/** Windows path → the forward-slash form git expects. */
export function toGitPath(p: string): string {
  return p.replace(/\\/g, '/');
}

/** git-appropriate null device. `nul` on Windows — Node's `os.devNull` is the
 *  NT-namespace form `\\.\nul`, which git cannot open as a config file. */
function gitNullDevice(): string {
  return process.platform === 'win32' ? 'nul' : '/dev/null';
}

function isolatedGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  env.GIT_CONFIG_GLOBAL = gitNullDevice();
  env.GIT_CONFIG_SYSTEM = gitNullDevice();
  env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_NAMESPACE', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'])
    {delete env[k];}
  return env;
}

/** Env that pins git at the shared store. Config isolation points the user's
 *  global+system gitconfig at the null device so a signing config or
 *  credential helper can never break a snapshot or pop a prompt mid-run. */
export function gitEnv(gitDir: string, workTree: string, indexFile?: string): NodeJS.ProcessEnv {
  const env = isolatedGitEnv();
  env.GIT_DIR = toGitPath(gitDir);
  env.GIT_WORK_TREE = toGitPath(workTree);
  if (indexFile) env.GIT_INDEX_FILE = toGitPath(indexFile);
  return env;
}

export async function runGit(args: string[], opts: RunGitOptions): Promise<GitResult> {
  const exe = await resolveGit();
  const env = opts.bare ? isolatedGitEnv() : gitEnv(opts.gitDir, opts.workTree, opts.indexFile);
  try {
    const r = await execFileAsync(exe, args, {
      env,
      cwd: (opts.cwd ?? opts.workTree).replace(/\\/g, '/'),
      windowsHide: true,
      timeout: opts.timeoutMs ?? checkpointTimeoutMs(),
    });
    return { ok: true, stdout: r.stdout.toString().trim(), stderr: r.stderr.toString().trim(), code: 0 };
  } catch (e) {
    const err = e as { code?: unknown; stdout?: unknown; stderr?: unknown; message?: string };
    return {
      ok: err.code === 0,
      stdout: String(err.stdout ?? '').trim(),
      stderr: String(err.stderr ?? err.message ?? '').trim(),
      code: typeof err.code === 'number' ? err.code : null,
    };
  }
}
