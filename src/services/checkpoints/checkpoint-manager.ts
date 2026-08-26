// Transparent whole-worktree snapshots via a single shared shadow git store
// (Hermes checkpoint_manager.py port). Before every file-mutating tool the
// agent snapshots the working tree; rollback restores from those commits.
// Storage: ~/.lucky/checkpoints/{store,indexes,projects,...} — one bare git
// repo whose content-addressed object DB deduplicates blobs across projects.
//
// NOT a tool — the LLM never sees it. Enabled by `checkpoints.enabled` in
// config; the agent calls ensureCheckpoint() before write/edit/destructive
// bash and newTurn() once per LLM iteration (per-turn dedup).

import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve } from 'node:path';
import type { Dirent } from 'node:fs';
import { mkdir, readdir, readFile, stat, rm, writeFile } from 'node:fs/promises';
import { loadConfig, getLuckyDir } from '@/config/index.js';
import { runGit, gitAvailable, checkpointTimeoutMs } from './git.js';
import logger from '@/utils/logger.js';

const log = logger('checkpoints');

const REFS_PREFIX = 'refs/hermes';
const PRUNE_MARKER = '.last_prune';
/** Skip huge directories — snapshotted trees that big are never worth it. */
const MAX_FILES = 50_000;
/** Valid git commit hash: 4–64 hex chars (short or full SHA-1/SHA-256). */
const COMMIT_HASH_RE = /^[0-9a-fA-F]{4,64}$/;

/** Default excludes written to store/info/exclude (hermes DEFAULT_EXCLUDES,
 *  verbatim) — the broad patterns that keep build output / binaries / secrets
 *  out of every snapshot. */
export const DEFAULT_EXCLUDES = [
  // Dependency / build output
  'node_modules/',
  'dist/',
  'build/',
  'target/',
  'out/',
  '.next/',
  '.nuxt/',
  // Caches
  '__pycache__/',
  '*.pyc',
  '*.pyo',
  '.cache/',
  '.pytest_cache/',
  '.mypy_cache/',
  '.ruff_cache/',
  'coverage/',
  '.coverage',
  // Virtualenvs
  '.venv/',
  'venv/',
  'env/',
  // VCS
  '.git/',
  '.hg/',
  '.svn/',
  // Worktrees (Hermes convention — don't recursively snapshot siblings)
  '.worktrees/',
  // Native / compiled binaries
  '*.so',
  '*.dylib',
  '*.dll',
  '*.o',
  '*.a',
  '*.jar',
  '*.class',
  '*.exe',
  '*.obj',
  // Media / large binaries
  '*.mp4',
  '*.mov',
  '*.mkv',
  '*.webm',
  '*.zip',
  '*.tar',
  '*.tar.gz',
  '*.tgz',
  '*.7z',
  '*.rar',
  '*.iso',
  // Secrets
  '.env',
  '.env.*',
  '.env.local',
  '.env.*.local',
  // OS junk
  '.DS_Store',
  'Thumbs.db',
  // Logs
  '*.log',
];

// ── Destructive terminal heuristic (hermes tool_dispatch_helpers) ──────────
// Command tokens that typically modify/delete files, plus output redirects
// that overwrite files (`>`, but not `>>`).
const DESTRUCTIVE_PATTERNS =
  /(?:^|\s|&&|\|\||;|`)(?:rm\s|rmdir\s|cp\s|install\s|mv\s|sed\s+-i|truncate\s|dd\s|shred\s|git\s+(?:reset|clean|checkout)\s)/;
const REDIRECT_OVERWRITE = /[^>]>[^>]|^>[^>]/;

/** Heuristic: does this terminal command look like it modifies/deletes files? */
export function isDestructiveCommand(cmd: string): boolean {
  if (!cmd) return false;
  return DESTRUCTIVE_PATTERNS.test(cmd) || REDIRECT_OVERWRITE.test(cmd);
}

export interface CheckpointEntry {
  /** 1-based position, newest = 1 (matches /rollback <N>). */
  n: number;
  hash: string;
  shortHash: string;
  timestamp: string;
  reason: string;
  filesChanged: number;
  insertions: number;
  deletions: number;
}

export interface RestoreResult {
  success: boolean;
  error?: string;
  restoredTo?: string;
  reason?: string;
  directory?: string;
  file?: string;
}

export interface PruneResult {
  scanned: number;
  deletedOrphan: number;
  deletedStale: number;
  errors: number;
  bytesFreed: number;
}

export interface ProjectMeta {
  workdir: string;
  created_at: number;
  last_touch: number;
}

export interface ProjectStatus extends ProjectMeta {
  _hash: string;
  exists: boolean;
  commits: number;
}

export interface StoreStatus {
  base: string;
  storeSizeBytes: number;
  totalSizeBytes: number;
  projectCount: number;
  projects: ProjectStatus[];
}

// ── path / hash helpers ─────────────────────────────────────────────────────

function normalizePath(p: string): string {
  return resolve(p);
}

function projectHash(workDir: string): string {
  return createHash('sha256').update(normalizePath(workDir)).digest('hex').slice(0, 16);
}

function refName(hash: string): string {
  return `${REFS_PREFIX}/${hash}`;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Recursive entry count, stopping early once past MAX_FILES. Dirs count too
 *  (a dir-heavy tree is still a huge snapshot). */
async function dirFileCount(dir: string): Promise<number> {
  let count = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = await readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      count++;
      if (count > MAX_FILES) return count;
      if (e.isDirectory()) stack.push(join(cur, e.name));
    }
  }
  return count;
}

/** Best-effort recursive size in bytes. 0 on error. */
async function dirSizeBytes(dir: string): Promise<number> {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = await readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(cur, e.name);
      if (e.isDirectory()) {
        stack.push(p);
        continue;
      }
      try {
        total += (await stat(p)).size;
      } catch {
        /* skip */
      }
    }
  }
  return total;
}

/** Validate a commit hash to prevent git argument injection. Returns an error
 *  string if invalid, null if valid (values starting with `-` would be parsed
 *  as git flags instead of revision specifiers). */
function validateCommitHash(hash: string): string | null {
  if (!hash || !hash.trim()) return 'Empty commit hash';
  if (hash.startsWith('-')) return "Invalid commit hash (must not start with '-')";
  if (!COMMIT_HASH_RE.test(hash)) return 'Invalid commit hash (expected 4-64 hex characters)';
  return null;
}

/** Validate a restore file path: relative + no traversal out of workDir. */
function validateFilePath(filePath: string, workDir: string): string | null {
  if (!filePath || !filePath.trim()) return 'Empty file path';
  if (isAbsolute(filePath)) return `File path must be relative, got absolute path: ${filePath}`;
  const abs = resolve(workDir, filePath);
  const rel = relative(workDir, abs);
  if (rel.startsWith('..') || isAbsolute(rel) || rel === '') {
    return `File path escapes the working directory via traversal: ${filePath}`;
  }
  return null;
}

export class CheckpointManager {
  readonly baseDir: string;
  readonly storeDir: string;

  private enabled = false;
  private autoPrune = true;
  private maxSnapshots = 20;
  private maxTotalSizeMb = 500;
  private maxFileSizeMb = 10;
  private retentionDays = 7;
  private minIntervalHours = 24;

  private _checkpointedDirs = new Set<string>();
  private _initialized = false;

  constructor(baseDir: string = join(getLuckyDir(), 'checkpoints')) {
    this.baseDir = baseDir;
    this.storeDir = join(baseDir, 'store');
  }

  /** Pull live config (hot-reloads via the mtime watcher) into the manager. */
  private _applyConfig(): void {
    const cp = loadConfig().checkpoints;
    this.enabled = cp?.enabled ?? false;
    this.autoPrune = cp?.autoPrune ?? true;
    this.maxSnapshots = Math.max(1, cp?.maxSnapshots ?? 20);
    this.maxTotalSizeMb = Math.max(0, cp?.maxTotalSizeMb ?? 500);
    this.maxFileSizeMb = Math.max(0, cp?.maxFileSizeMb ?? 10);
    this.retentionDays = cp?.retentionDays ?? 7;
    this.minIntervalHours = cp?.minIntervalHours ?? 24;
  }

  // ── turn lifecycle ────────────────────────────────────────────────────────

  /** Reset the per-iteration dedup set. Call once per LLM iteration at the
   *  top of the loop so each iteration snapshots a dir at most once. */
  newTurn(): void {
    this._checkpointedDirs.clear();
  }

  // ── public API ────────────────────────────────────────────────────────────

  /** Take a checkpoint for `workDir` if enabled and not already done this
   *  turn. Returns true if a snapshot was taken. Never raises — all errors
   *  are swallowed and logged at debug. */
  async ensureCheckpoint(workDir: string, reason = 'auto'): Promise<boolean> {
    this._applyConfig();
    if (!this.enabled) return false;
    if (!(await gitAvailable())) return false;

    const absDir = normalizePath(workDir);
    // Skip root and home — snapshots must never sweep the whole disk.
    if (parse(absDir).root === absDir || absDir === homedir()) return false;

    if (this._checkpointedDirs.has(absDir)) return false;
    this._checkpointedDirs.add(absDir);

    try {
      return await this._take(absDir, reason);
    } catch (e) {
      log.debug('checkpoint failed (non-fatal): %s', (e as Error).message);
      return false;
    }
  }

  /** List checkpoints for a directory, most recent first, `n` = 1-based index
   *  (newest = 1) so `/rollback <N>` maps directly onto the entries. */
  async list(workDir: string): Promise<CheckpointEntry[]> {
    const absDir = normalizePath(workDir);
    if (!(await this._storeInitialized())) return [];
    const ref = refName(projectHash(absDir));
    const r = await runGit(['log', ref, '--format=%H|%h|%aI|%s', '-n', String(this.maxSnapshots)], {
      gitDir: this.storeDir,
      workTree: absDir,
      allowedCodes: new Set([128, 129]),
    });
    if (!r.ok || !r.stdout) return [];
    const entries: CheckpointEntry[] = [];
    for (const line of r.stdout.split(/\r?\n/).filter(Boolean)) {
      const parts = line.split('|', 4);
      if (parts.length !== 4) continue;
      const [hash, shortHash, timestamp, reason] = parts as [string, string, string, string];
      const entry: CheckpointEntry = {
        n: entries.length + 1,
        hash,
        shortHash,
        timestamp,
        reason,
        filesChanged: 0,
        insertions: 0,
        deletions: 0,
      };
      const statR = await runGit(['diff', '--shortstat', `${hash}~1`, hash], {
        gitDir: this.storeDir,
        workTree: absDir,
        allowedCodes: new Set([128, 129]),
      });
      if (statR.ok && statR.stdout) this._parseShortstat(statR.stdout, entry);
      entries.push(entry);
    }
    return entries;
  }

  /** Resolve a rollback target — an integer (1-based, newest = 1) or a commit
   *  hash — to a commit hash. Returns null when unresolvable. */
  async resolveSnapshot(workDir: string, refOrIndex: string | number): Promise<string | null> {
    const s = String(refOrIndex);
    if (COMMIT_HASH_RE.test(s) && !s.startsWith('-')) return s;
    const idx = Number(s);
    if (Number.isInteger(idx) && idx > 0) {
      const entries = await this.list(workDir);
      const hit = entries.find((e) => e.n === idx);
      if (hit) return hit.hash;
    }
    return null;
  }

  /** Restore a directory (or a single file within it) to a checkpoint.
   *  Takes a pre-rollback snapshot first so the undo itself is undoable. */
  async restore(hash: string, workDir: string, filePath?: string): Promise<RestoreResult> {
    const hashErr = validateCommitHash(hash);
    if (hashErr) return { success: false, error: hashErr };
    const absDir = normalizePath(workDir);
    if (filePath) {
      const pathErr = validateFilePath(filePath, absDir);
      if (pathErr) return { success: false, error: pathErr };
    }
    if (!(await this._storeInitialized())) return { success: false, error: 'No checkpoints exist for this directory' };

    const cat = await runGit(['cat-file', '-t', hash], { gitDir: this.storeDir, workTree: absDir });
    if (!cat.ok) return { success: false, error: `Checkpoint '${hash}' not found` };

    await this._take(absDir, `pre-rollback snapshot (restoring to ${hash.slice(0, 8)})`);

    const indexFile = this._indexPath(projectHash(absDir));
    const target = filePath ? relative(absDir, resolve(absDir, filePath)).replace(/\\/g, '/') : '.';
    const co = await runGit(['checkout', hash, '--', target], {
      gitDir: this.storeDir,
      workTree: absDir,
      indexFile,
      timeoutMs: checkpointTimeoutMs() * 2,
    });
    if (!co.ok) return { success: false, error: `Restore failed: ${co.stderr}` };

    const reasonR = await runGit(['log', '--format=%s', '-1', hash], { gitDir: this.storeDir, workTree: absDir });
    const result: RestoreResult = {
      success: true,
      restoredTo: hash.slice(0, 8),
      reason: reasonR.ok && reasonR.stdout ? reasonR.stdout : 'unknown',
      directory: absDir,
    };
    if (filePath) result.file = filePath;
    return result;
  }

  /** Preview the diff between a checkpoint and the current working tree. */
  async diff(
    hash: string,
    workDir: string
  ): Promise<{ success: boolean; error?: string; stat?: string; diff?: string }> {
    const hashErr = validateCommitHash(hash);
    if (hashErr) return { success: false, error: hashErr };
    const absDir = normalizePath(workDir);
    if (!(await this._storeInitialized())) return { success: false, error: 'No checkpoints exist for this directory' };

    const cat = await runGit(['cat-file', '-t', hash], { gitDir: this.storeDir, workTree: absDir });
    if (!cat.ok) return { success: false, error: `Checkpoint '${hash}' not found` };

    // Stage current worktree state into the per-project index to compare.
    const indexFile = this._indexPath(projectHash(absDir));
    await runGit(['add', '-A'], {
      gitDir: this.storeDir,
      workTree: absDir,
      indexFile,
      timeoutMs: checkpointTimeoutMs() * 2,
    });
    const statR = await runGit(['diff', '--stat', hash, '--cached'], {
      gitDir: this.storeDir,
      workTree: absDir,
      indexFile,
    });
    const diffR = await runGit(['diff', hash, '--cached', '--no-color'], {
      gitDir: this.storeDir,
      workTree: absDir,
      indexFile,
    });
    // Reset the index back to the project ref tip so the next add stays clean.
    await runGit(['read-tree', refName(projectHash(absDir))], {
      gitDir: this.storeDir,
      workTree: absDir,
      indexFile,
      allowedCodes: new Set([128]),
    });

    if (!statR.ok && !diffR.ok) return { success: false, error: 'Could not generate diff' };
    return { success: true, stat: statR.ok ? statR.stdout : '', diff: diffR.ok ? diffR.stdout : '' };
  }

  /** Sweep the store: delete refs whose workdir is gone (orphan) or whose
   *  last_touch is older than retentionDays (stale), then GC, then drop the
   *  oldest commits per project until under maxTotalSizeMb. Never raises. */
  async prune(retentionDays?: number, maxTotalSizeMb?: number, deleteOrphans = true): Promise<PruneResult> {
    this._applyConfig();
    const retention = retentionDays ?? this.retentionDays;
    const capMb = maxTotalSizeMb ?? this.maxTotalSizeMb;
    const result: PruneResult = { scanned: 0, deletedOrphan: 0, deletedStale: 0, errors: 0, bytesFreed: 0 };
    if (!(await this._storeInitialized())) return result;

    const sizeBefore = await dirSizeBytes(this.baseDir);
    const cutoff = retention > 0 ? Date.now() / 1000 - retention * 86400 : 0;
    for (const meta of await this._listProjects()) {
      const dirHash = meta._hash ?? '';
      const workdir = meta.workdir ?? '';
      if (!dirHash) continue;
      result.scanned++;
      let reason: 'orphan' | 'stale' | null = null;
      if (deleteOrphans && (!workdir || !(await pathExists(workdir)))) reason = 'orphan';
      else if (retention > 0 && meta.last_touch > 0 && meta.last_touch < cutoff) reason = 'stale';
      if (!reason) continue;
      const ref = refName(dirHash);
      const del = await runGit(['update-ref', '-d', ref], {
        gitDir: this.storeDir,
        workTree: this.baseDir,
        cwd: this.baseDir,
        allowedCodes: new Set([128]),
      });
      if (!del.ok) {
        result.errors++;
        continue;
      }
      await rm(this._indexPath(dirHash), { force: true }).catch(() => {});
      await rm(this._projectMetaPath(dirHash), { force: true }).catch(() => {});
      if (reason === 'orphan') result.deletedOrphan++;
      else result.deletedStale++;
    }

    await this._gc();
    if (capMb > 0) await this._enforceSizeCap(capMb);

    const sizeAfter = await dirSizeBytes(this.baseDir);
    result.bytesFreed = Math.max(result.bytesFreed, sizeBefore - sizeAfter);
    return result;
  }

  /** Idempotent auto-prune wrapper (startup): skips within minIntervalHours
   *  via the `.last_prune` marker. Respects `checkpoints.autoPrune`. */
  async maybeAutoPrune(): Promise<{ skipped: boolean; result?: PruneResult; error?: string }> {
    this._applyConfig();
    const out: { skipped: boolean; result?: PruneResult; error?: string } = { skipped: false };
    if (!this.autoPrune) return out;
    try {
      if (!(await pathExists(this.baseDir))) {
        out.result = { scanned: 0, deletedOrphan: 0, deletedStale: 0, errors: 0, bytesFreed: 0 };
        return out;
      }
      const marker = join(this.baseDir, PRUNE_MARKER);
      const now = Date.now() / 1000;
      if (await pathExists(marker)) {
        try {
          const last = Number((await readFile(marker, 'utf-8')).trim());
          if (now - last < this.minIntervalHours * 3600) {
            out.skipped = true;
            return out;
          }
        } catch {
          /* corrupt marker — treat as no prior run */
        }
      }
      out.result = await this.prune();
      await writeFile(marker, String(now), 'utf-8').catch(() => {});
      const total = out.result.deletedOrphan + out.result.deletedStale;
      if (total > 0) {
        log.info(
          'checkpoint auto-maintenance: pruned %d entry(ies) (%d orphan, %d stale), reclaimed %s MB',
          total,
          out.result.deletedOrphan,
          out.result.deletedStale,
          (out.result.bytesFreed / (1024 * 1024)).toFixed(1)
        );
      }
    } catch (e) {
      log.warn('checkpoint auto-maintenance failed: %s', (e as Error).message);
      out.error = (e as Error).message;
    }
    return out;
  }

  /** Store summary: total size, project count, per-project breakdown. */
  async status(): Promise<StoreStatus> {
    const out: StoreStatus = {
      base: this.baseDir,
      storeSizeBytes: 0,
      totalSizeBytes: 0,
      projectCount: 0,
      projects: [],
    };
    if (!(await pathExists(this.baseDir))) return out;
    if (await pathExists(this.storeDir)) {
      out.storeSizeBytes = await dirSizeBytes(this.storeDir);
      if (await this._storeInitialized()) {
        for (const meta of await this._listProjects()) {
          const dirHash = meta._hash ?? '';
          const workdir = meta.workdir ?? '';
          const ref = refName(dirHash);
          const countR = await runGit(['rev-list', '--count', ref], {
            gitDir: this.storeDir,
            workTree: this.baseDir,
            cwd: this.baseDir,
            allowedCodes: new Set([128]),
          });
          const commits = countR.ok ? Number(countR.stdout) : 0;
          out.projects.push({
            _hash: dirHash,
            workdir,
            exists: Boolean(workdir) && (await pathExists(workdir)),
            created_at: meta.created_at,
            last_touch: meta.last_touch,
            commits: Number.isFinite(commits) ? commits : 0,
          });
        }
      }
    }
    out.projectCount = out.projects.length;
    out.totalSizeBytes = await dirSizeBytes(this.baseDir);
    return out;
  }

  /** Delete the entire checkpoint base (all rollback history). Irreversible. */
  async clearAll(): Promise<{ bytesFreed: number; deleted: boolean }> {
    const out = { bytesFreed: 0, deleted: false };
    if (!(await pathExists(this.baseDir))) return out;
    const size = await dirSizeBytes(this.baseDir);
    try {
      await rm(this.baseDir, { recursive: true, force: true });
      this._initialized = false;
      this._checkpointedDirs.clear();
      out.bytesFreed = size;
      out.deleted = true;
    } catch (e) {
      log.warn('could not clear checkpoint base %s: %s', this.baseDir, (e as Error).message);
    }
    return out;
  }

  // ── internal: store init ─────────────────────────────────────────────────

  /** Initialise the shared bare store + info/exclude on first use. */
  private async _ensureInit(): Promise<boolean> {
    if (this._initialized) return true;
    try {
      await mkdir(this.baseDir, { recursive: true });
      await mkdir(join(this.storeDir, 'indexes'), { recursive: true });
      await mkdir(join(this.storeDir, 'projects'), { recursive: true });
      if (!(await pathExists(join(this.storeDir, 'HEAD')))) {
        // `git init --bare` rejects GIT_WORK_TREE, so run with the bare env
        // (config isolation only) and pass the store path as the argument.
        const init = await runGit(['init', '--bare', this.storeDir.replace(/\\/g, '/')], {
          gitDir: this.storeDir,
          workTree: this.baseDir,
          bare: true,
          cwd: this.baseDir,
        });
        if (!init.ok) {
          log.warn('checkpoint store init failed: %s', init.stderr);
          return false;
        }
        await this._storeConfig();
        await mkdir(join(this.storeDir, 'info'), { recursive: true });
        await writeFile(join(this.storeDir, 'info', 'exclude'), `${DEFAULT_EXCLUDES.join('\n')}\n`, 'utf-8');
      }
      this._initialized = true;
      return true;
    } catch (e) {
      log.warn('checkpoint store init failed: %s', (e as Error).message);
      return false;
    }
  }

  /** Store-local git identity + safety config (isolated by the GIT_CONFIG_*
   *  env vars, belt-and-suspenders for any path that bypasses them). */
  private async _storeConfig(): Promise<void> {
    const opts = { gitDir: this.storeDir, workTree: this.baseDir, cwd: this.baseDir };
    await runGit(['config', 'user.email', 'lucky@local'], opts);
    await runGit(['config', 'user.name', 'Lucky Checkpoint'], opts);
    await runGit(['config', 'commit.gpgsign', 'false'], opts);
    await runGit(['config', 'tag.gpgSign', 'false'], opts);
    await runGit(['config', 'gc.auto', '0'], opts);
  }

  private async _storeInitialized(): Promise<boolean> {
    return pathExists(join(this.storeDir, 'HEAD'));
  }

  private _indexPath(hash: string): string {
    return join(this.storeDir, 'indexes', hash);
  }

  private _projectMetaPath(hash: string): string {
    return join(this.storeDir, 'projects', `${hash}.json`);
  }

  /** Create or update projects/<hash>.json with workdir + timestamps. */
  private async _touchProject(workDir: string): Promise<void> {
    const hash = projectHash(workDir);
    const metaPath = this._projectMetaPath(hash);
    const now = Date.now() / 1000;
    const meta: ProjectMeta = { workdir: normalizePath(workDir), created_at: now, last_touch: now };
    try {
      const existing = JSON.parse(await readFile(metaPath, 'utf-8')) as ProjectMeta;
      if (existing && typeof existing === 'object') meta.created_at = existing.created_at ?? now;
    } catch {
      /* no existing meta */
    }
    await mkdir(join(this.storeDir, 'projects'), { recursive: true }).catch(() => {});
    await writeFile(metaPath, JSON.stringify(meta), 'utf-8').catch((e) =>
      log.debug('could not write project metadata %s: %s', metaPath, (e as Error).message)
    );
  }

  private async _listProjects(): Promise<Array<ProjectMeta & { _hash: string }>> {
    const dir = join(this.storeDir, 'projects');
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const out: Array<ProjectMeta & { _hash: string }> = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const hash = name.slice(0, -5);
      try {
        const meta = JSON.parse(await readFile(join(dir, name), 'utf-8')) as ProjectMeta;
        if (meta && typeof meta === 'object') out.push({ ...meta, _hash: hash });
      } catch {
        /* skip unreadable meta */
      }
    }
    return out;
  }

  // ── internal: snapshot ───────────────────────────────────────────────────

  /** Take a snapshot. Returns true on success. Never throws into callers
   *  (ensureCheckpoint wraps it) but may leave debug logs behind. */
  private async _take(workDir: string, reason: string): Promise<boolean> {
    if (!(await this._ensureInit())) return false;
    await this._touchProject(workDir);
    if ((await dirFileCount(workDir)) > MAX_FILES) {
      log.debug('checkpoint skipped: >%d files in %s', MAX_FILES, workDir);
      return false;
    }

    const dirHash = projectHash(workDir);
    const indexFile = this._indexPath(dirHash);
    const ref = refName(dirHash);
    const gitOps = { gitDir: this.storeDir, workTree: workDir };

    // Seed the per-project index from the last ref tip so the diff/commit
    // machinery sees only changes since then. No ref yet → fresh index.
    const tip = await this._refTip(ref, workDir);
    if (tip) {
      await runGit(['read-tree', tip], { ...gitOps, indexFile, allowedCodes: new Set([128]) });
    }
    await mkdir(join(this.storeDir, 'indexes'), { recursive: true });

    const add = await runGit(['add', '-A'], { ...gitOps, indexFile, timeoutMs: checkpointTimeoutMs() * 2 });
    if (!add.ok) {
      log.debug('checkpoint git-add failed: %s', add.stderr);
      return false;
    }

    if (this.maxFileSizeMb > 0) await this._dropOversize(workDir, indexFile);

    if (tip) {
      // diff-index --cached --quiet exits 0 when the index matches the tip.
      const diff = await runGit(['diff-index', '--cached', '--quiet', tip], {
        ...gitOps,
        indexFile,
        allowedCodes: new Set([1]),
      });
      if (diff.ok) {
        log.debug('checkpoint skipped: no changes in %s', workDir);
        return false;
      }
    } else {
      const ls = await runGit(['ls-files', '--cached'], { ...gitOps, indexFile });
      if (ls.ok && !ls.stdout) {
        log.debug('checkpoint skipped: empty tree in %s', workDir);
        return false;
      }
    }

    const tree = await runGit(['write-tree'], { ...gitOps, indexFile });
    if (!tree.ok || !tree.stdout) return false;

    const commitArgs = ['commit-tree', tree.stdout, '-m', reason, '--no-gpg-sign'];
    if (tip) commitArgs.push('-p', tip);
    const commit = await runGit(commitArgs, { ...gitOps, indexFile });
    if (!commit.ok || !commit.stdout) return false;

    const updateArgs = tip ? ['update-ref', ref, commit.stdout, tip] : ['update-ref', ref, commit.stdout];
    const update = await runGit(updateArgs, gitOps);
    if (!update.ok) return false;

    log.debug('checkpoint taken in %s: %s (%s)', workDir, reason, commit.stdout.slice(0, 8));
    await this._prune(workDir, ref);
    await this._enforceSizeCap();
    return true;
  }

  private async _refTip(ref: string, workDir: string): Promise<string> {
    const r = await runGit(['rev-parse', '--verify', `${ref}^{commit}`], {
      gitDir: this.storeDir,
      workTree: workDir,
      allowedCodes: new Set([128]),
    });
    return r.ok ? r.stdout.trim() : '';
  }

  /** Remove any staged file larger than max_file_size_mb from the index, so
   *  snapshots keep source while refusing generated assets (datasets, model
   *  weights, videos). */
  private async _dropOversize(workDir: string, indexFile: string): Promise<void> {
    const cap = this.maxFileSizeMb * 1024 * 1024;
    if (cap <= 0) return;
    const ls = await runGit(['ls-files', '--cached', '-z'], { gitDir: this.storeDir, workTree: workDir, indexFile });
    if (!ls.ok || !ls.stdout) return;
    const paths = ls.stdout.split('\0').filter(Boolean);
    const oversize: string[] = [];
    for (const rel of paths) {
      try {
        if ((await stat(join(workDir, rel))).size > cap) oversize.push(rel);
      } catch {
        /* vanished between list and stat */
      }
    }
    if (!oversize.length) return;
    log.debug('checkpoint: dropping %d oversize file(s) (>%d MB) from index', oversize.length, this.maxFileSizeMb);
    const BATCH = 200;
    for (let i = 0; i < oversize.length; i += BATCH) {
      await runGit(['rm', '--cached', '--quiet', '--', ...oversize.slice(i, i + BATCH)], {
        gitDir: this.storeDir,
        workTree: workDir,
        indexFile,
        allowedCodes: new Set([128]),
      });
    }
  }

  /** Keep only the last maxSnapshots commits on a project ref: rewrite the
   *  ref to a rebuilt linear chain, then gc the now-unreachable objects. */
  private async _prune(workDir: string, ref: string): Promise<void> {
    const countR = await runGit(['rev-list', '--count', ref], {
      gitDir: this.storeDir,
      workTree: workDir,
      allowedCodes: new Set([128]),
    });
    if (!countR.ok) return;
    const count = Number(countR.stdout);
    if (!Number.isFinite(count) || count <= this.maxSnapshots) return;

    const listR = await runGit(['rev-list', '--reverse', ref], { gitDir: this.storeDir, workTree: workDir });
    if (!listR.ok || !listR.stdout) return;
    const keep = listR.stdout.split(/\r?\n/).filter(Boolean).slice(-this.maxSnapshots);

    let newParent = '';
    for (const sha of keep) {
      const treeR = await runGit(['rev-parse', `${sha}^{tree}`], { gitDir: this.storeDir, workTree: workDir });
      if (!treeR.ok || !treeR.stdout) return;
      const msgR = await runGit(['log', '--format=%s', '-1', sha], { gitDir: this.storeDir, workTree: workDir });
      const args = [
        'commit-tree',
        treeR.stdout,
        '-m',
        msgR.ok && msgR.stdout ? msgR.stdout : 'checkpoint',
        '--no-gpg-sign',
      ];
      if (newParent) args.push('-p', newParent);
      const cR = await runGit(args, { gitDir: this.storeDir, workTree: workDir });
      if (!cR.ok || !cR.stdout) return;
      newParent = cR.stdout;
    }
    if (!newParent) return;
    await runGit(['update-ref', ref, newParent], { gitDir: this.storeDir, workTree: workDir });
    await this._gc();
  }

  /** Round-robin drop the oldest commit per ref until the store fits under
   *  the size cap. */
  private async _enforceSizeCap(capMb?: number): Promise<void> {
    const cap = (capMb ?? this.maxTotalSizeMb) * 1024 * 1024;
    if (cap <= 0) return;
    const gitOps = { gitDir: this.storeDir, workTree: this.baseDir, cwd: this.baseDir };
    let size = await dirSizeBytes(this.storeDir);
    if (size <= cap) return;
    log.info(
      'checkpoint store exceeded %d MB (actual %d MB) — pruning oldest',
      capMb ?? this.maxTotalSizeMb,
      Math.floor(size / (1024 * 1024))
    );

    const refs = await this._allRefs();
    for (let i = 0; i < 20; i++) {
      size = await dirSizeBytes(this.storeDir);
      if (size <= cap) break;
      let anyDropped = false;
      for (const ref of refs) {
        const countR = await runGit(['rev-list', '--count', ref], { ...gitOps, allowedCodes: new Set([128]) });
        const count = countR.ok ? Number(countR.stdout) : 0;
        if (!Number.isFinite(count) || count <= 1) continue; // keep ≥1 snapshot per project
        const listR = await runGit(['rev-list', '--reverse', ref], gitOps);
        if (!listR.ok || !listR.stdout) continue;
        const keep = listR.stdout.split(/\r?\n/).filter(Boolean).slice(1); // drop oldest
        let newParent = '';
        let fail = false;
        for (const sha of keep) {
          const treeR = await runGit(['rev-parse', `${sha}^{tree}`], gitOps);
          if (!treeR.ok || !treeR.stdout) {
            fail = true;
            break;
          }
          const msgR = await runGit(['log', '--format=%s', '-1', sha], gitOps);
          const args = [
            'commit-tree',
            treeR.stdout,
            '-m',
            msgR.ok && msgR.stdout ? msgR.stdout : 'checkpoint',
            '--no-gpg-sign',
          ];
          if (newParent) args.push('-p', newParent);
          const cR = await runGit(args, gitOps);
          if (!cR.ok || !cR.stdout) {
            fail = true;
            break;
          }
          newParent = cR.stdout;
        }
        if (fail || !newParent) continue;
        await runGit(['update-ref', ref, newParent], gitOps);
        anyDropped = true;
      }
      if (!anyDropped) break;
    }
    await this._gc();
  }

  private async _allRefs(): Promise<string[]> {
    const r = await runGit(['for-each-ref', '--format=%(refname)', REFS_PREFIX], {
      gitDir: this.storeDir,
      workTree: this.baseDir,
      cwd: this.baseDir,
      allowedCodes: new Set([128]),
    });
    return r.ok && r.stdout ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
  }

  /** Reflog-expire + gc so objects from dropped refs are reclaimed. */
  private async _gc(): Promise<void> {
    const gitOps = { gitDir: this.storeDir, workTree: this.baseDir, cwd: this.baseDir };
    await runGit(['reflog', 'expire', '--expire=now', '--all'], gitOps);
    await runGit(['gc', '--prune=now', '--quiet'], { ...gitOps, timeoutMs: checkpointTimeoutMs() * 3 });
    // `git gc` can remove empty refs/ dirs on a bare store; recreate them or
    // later `git add -A` fails with "not a git repository".
    await mkdir(join(this.storeDir, 'refs', 'heads'), { recursive: true }).catch(() => {});
    await mkdir(join(this.storeDir, 'branches'), { recursive: true }).catch(() => {});
  }

  private _parseShortstat(statLine: string, entry: CheckpointEntry): void {
    const files = statLine.match(/(\d+) file/);
    if (files) entry.filesChanged = Number(files[1]);
    const ins = statLine.match(/(\d+) insertion/);
    if (ins) entry.insertions = Number(ins[1]);
    const del = statLine.match(/(\d+) deletion/);
    if (del) entry.deletions = Number(del[1]);
  }
}

let _instance: CheckpointManager | undefined;

/** Module singleton — created lazily on first access; a fire-and-forget
 *  auto-prune sweep (idempotent, marker-gated) rides along on first creation
 *  as the startup-maintenance hook. */
export function getCheckpointManager(): CheckpointManager {
  if (!_instance) {
    _instance = new CheckpointManager();
    void _instance.maybeAutoPrune().catch(() => {});
  }
  return _instance;
}
