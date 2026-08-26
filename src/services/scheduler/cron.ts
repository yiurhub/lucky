/**
 * Cron service — croner-based scheduling. A job holds a sessionId (the
 * session that created it); when it fires the callback (`setCronCallback`)
 * injects the job prompt into that same session — no scratch session.
 */
import { getLuckyDir } from '@/config/index.js';
import { watch } from 'fs';
import { mkdir, readFile, writeFile, unlink, readdir, stat, open, access } from 'fs/promises';
import { join, extname, isAbsolute } from 'path';
import { Cron } from 'croner';
import { getSessionCwd } from '@/services/session/sessions.js';
import { cachedByMtimes } from '@/services/bootstrap/cache.js';
import { onceProcessOn } from '@/utils/logger.js';
import createLogger from '@/utils/logger.js';

const log = createLogger('cron');
const CRON_DIR = join(getLuckyDir(), 'cron');
const HISTORY_DIR = join(CRON_DIR, 'history');
/** Cross-process fire lock + last-fired state (at-most-once). The agent
 *  can run as `serve` AND a task/cron worker touching the same job dir;
 *  a plain croner timer would double-fire. `claimFire` is an O_EXCL create
 *  so only one process wins; a stale lock (crashed holder) is reclaimed
 *  after the TTL. `lastFiredAt` lives in cron/state/ (sibling of history —
 *  ignored by the job.json watcher) and is advanced BEFORE invoking so a
 *  crash mid-fire never double-runs on restart. */
const LOCK_DIR = join(CRON_DIR, '.locks');
const STATE_DIR = join(CRON_DIR, 'state');
const LOCK_TTL_MS = 5 * 60_000;
const lockFile = (id: string) => join(LOCK_DIR, `${id}.lock`);
const stateFile = (id: string) => join(STATE_DIR, `${id}.json`);

async function claimFire(id: string): Promise<boolean> {
  try {
    await mkdir(LOCK_DIR, { recursive: true });
    const p = lockFile(id);
    try {
      await access(p);
      // Held — reclaim only when the holder is gone (TTL expired).
      try {
        const meta = JSON.parse(await readFile(p, 'utf-8'));
        if (Date.now() - meta.at < LOCK_TTL_MS) return false;
      } catch {
        return false;
      }
      await unlink(p).catch(() => undefined);
    } catch {
      /* absent → free */
    }
    const fh = await open(p, 'wx');
    try {
      await fh.writeFile(JSON.stringify({ at: Date.now(), pid: process.pid }));
    } finally {
      await fh.close();
    }
    return true;
  } catch {
    return false;
  }
}

async function releaseFire(id: string): Promise<void> {
  try {
    await unlink(lockFile(id));
  } catch {}
}

async function readLastFired(id: string): Promise<number | undefined> {
  try {
    const s = JSON.parse(await readFile(stateFile(id), 'utf-8'));
    return typeof s.lastFiredAt === 'number' ? s.lastFiredAt : undefined;
  } catch {
    return undefined;
  }
}

async function writeLastFired(id: string, ts: number): Promise<void> {
  try {
    await mkdir(STATE_DIR, { recursive: true });
    await writeFile(stateFile(id), JSON.stringify({ lastFiredAt: ts }));
  } catch {
    /* best-effort — last-fired is an at-most-once helper, not a contract */
  }
}
/** Runtime killswitch — touch this file (`touch ~/.lucky/cron/.disabled`)
 *  to halt every scheduled job without unregistering them. The croner
 *  callback re-checks the file on every fire so toggling the killswitch
 *  is live (no cron restart needed). The TUI status bar reads the same
 *  flag so the user can see the disabled state. */
const KILLSWITCH_PATH = join(CRON_DIR, '.disabled');
export async function isCronKillswitchOn(): Promise<boolean> {
  try {
    await stat(KILLSWITCH_PATH);
    return true;
  } catch {
    return false;
  }
}

/** One cron fire record. Append-only at cron/history/<jobId>.jsonl;
 *  capped at 200 lines (rotated to 150 on append) so the file never
 *  grows unbounded. `usage` carries the scratch session's last
 *  assistant usage_metadata so the renderer can show lifetime totals
 *  without re-reading checkpoints. `result` is the raw LLM output
 *  for the run — kept inline so the cron detail modal can render
 *  it without a second checkpoint read. */
export interface CronRun {
  ts: number;
  durationMs: number;
  ok: boolean;
  error?: string;
  result?: string;
  usage?: { input?: number; output?: number; cost?: number };
}

const historyFile = (id: string) => join(HISTORY_DIR, `${id}.jsonl`);

/** Append a single run record and rotate the file if it grows past
 *  the cap. Rotation is a tail-rewrite (last 150 lines) — only fires
 *  when the cap is exceeded, so steady-state cost is one writeFile.
 *  Best-effort: the run already happened by the time we get here, so
 *  a write failure is logged and swallowed rather than rethrown to
 *  the croner callback. */
export async function appendCronRun(jobId: string, run: CronRun): Promise<void> {
  const file = historyFile(jobId);
  try {
    await mkdir(HISTORY_DIR, { recursive: true });
    await writeFile(file, JSON.stringify(run) + '\n', { flag: 'a' });
    const text = await readFile(file, 'utf-8');
    const lines = text.split('\n').filter(Boolean);
    if (lines.length > 200) await writeFile(file, lines.slice(-150).join('\n') + '\n');
  } catch (e: any) {
    log.error({ err: e?.message ?? String(e), jobId }, 'appendCronRun failed');
  }
}

/** Read the most recent N runs (newest first) from the history file.
 *  mtime-cached so the cron list endpoint doesn't re-parse on every
 *  poll; cleared by appendCronRun's mtime bump. */
export async function readCronRuns(jobId: string, limit = 50): Promise<CronRun[]> {
  const file = historyFile(jobId);
  return cachedByMtimes(`cronRuns:${jobId}`, [file], async () => {
    try {
      const text = (await readFile(file, 'utf-8')).trim();
      if (!text) return [];
      const lines = text.split('\n').filter(Boolean);
      return lines
        .slice(-limit)
        .reverse()
        .map((l) => {
          try {
            return JSON.parse(l) as CronRun;
          } catch {
            return null;
          }
        })
        .filter(Boolean) as CronRun[];
    } catch {
      return [];
    }
  });
}

export interface CronJob {
  id: string;
  name: string;
  cron: string; // cron expression (5 or 6 fields)
  task: string; // description / prompt for the agent
  sessionId: string; // which session the trigger result belongs to
  enabled: boolean;
  runOnce?: boolean; // delete after first execution
  workdir?: string; // absolute anchor dir captured at creation
  /** Hermes `permanent` parity — a recurring job expires after 7 days unless
   *  this is set, so forgotten schedules don't accumulate forever. */
  permanent?: boolean;
  /** Wall-clock expiry (createdAt + 7d for non-permanent recurring jobs).
   *  Checked at fire time + startup; an expired job is removed. */
  expiresAt?: number;
  createdAt: number;
}

/** Hermes `MAX_JOBS` parity — a hard ceiling on persisted jobs so a runaway
 *  scheduler can't fill the cron dir. addCronJob refuses past this. */
export const MAX_CRON_JOBS = 50;
/** Hermes recurring-job TTL — non-permanent recurring jobs auto-expire so
 *  forgotten schedules don't accumulate. runOnce jobs are exempt. */
const RECURRING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const activeJobs = new Map<string, any>(); // croner Cron instances

// Agent callback — set by init at startup
type CronCallback = (job: CronJob) => Promise<string>;
let onCronTrigger: CronCallback | null = null;

/** Register the agent-invoke callback that every cron trigger calls. */
export function setCronCallback(fn: CronCallback): void {
  onCronTrigger = fn;
}

/** Fire a cron job immediately, routing through the same callback
 *  croner uses for scheduled ticks. IPC `POST /:id/run` calls this
 *  instead of going through task machinery — one path means one
 *  history record. */
export async function triggerCronNow(id: string): Promise<string | null> {
  const job = await getCronJob(id);
  if (!job || !onCronTrigger) return null;
  return onCronTrigger(job);
}

async function ensureDir() {
  await mkdir(CRON_DIR, { recursive: true });
}

function jobPath(id: string): string {
  return join(CRON_DIR, `${id}.json`);
}

async function saveJob(job: CronJob): Promise<void> {
  await ensureDir();
  await writeFile(jobPath(job.id), JSON.stringify(job, null, 2));
}

/** Shared fire path — used by the croner timer AND startup catch-up so both
 *  run the identical at-most-once sequence. `job` is a snapshot; runOnce
 *  removal acts on the job file, not the in-memory Cron instance (the caller
 *  stops it after). */
async function runCronFire(job: CronJob, instance?: { stop: () => void }): Promise<void> {
  // Hermes recurring-TTL parity: a non-permanent recurring job past its
  // expiresAt is removed and skipped (forgotten schedules don't accumulate).
  if (job.expiresAt && Date.now() >= job.expiresAt) {
    log.info({ job: job.name, id: job.id }, 'recurring job expired — removing');
    await removeCronJob(job.id);
    return;
  }
  if (await isCronKillswitchOn()) {
    log.debug({ job: job.name, id: job.id }, 'skip — cron killswitch on');
    return;
  }
  // At-most-once cross-process claim; a concurrent `serve`/worker holding the
  // lock makes this process skip without firing.
  if (!(await claimFire(job.id))) {
    log.debug({ job: job.name, id: job.id }, 'skip — another process is firing');
    return;
  }
  try {
    // Pre-advance last-fired BEFORE invoking: a crash mid-fire must not let
    // the restart catch-up re-run the same tick.
    await writeLastFired(job.id, Date.now());
    log.info({ job: job.name, id: job.id }, 'triggered');
    if (onCronTrigger) await onCronTrigger(job);
  } catch (e: any) {
    log.error({ err: e.message, job: job.name, id: job.id }, 'cron error');
  } finally {
    await releaseFire(job.id);
  }
  if (job.runOnce) {
    instance?.stop();
    activeJobs.delete(job.id);
    await unlink(jobPath(job.id)).catch(() => undefined);
    // History + last-fired state live in subdirs (separate from session);
    // unlink both so runOnce doesn't leave orphans pointing at a deleted job.
    await unlink(historyFile(job.id)).catch(() => undefined);
    await unlink(stateFile(job.id)).catch(() => undefined);
    log.info({ job: job.name, id: job.id }, 'one-shot job removed');
  }
}

async function scheduleJob(job: CronJob): Promise<void> {
  // Deschedule existing instance
  const existing = activeJobs.get(job.id);
  if (existing) existing.stop();

  if (!job.enabled) return;

  const expr = job.cron.trim().split(/\s+/).length === 5 ? '0 ' + job.cron.trim() : job.cron;
  let instance!: { stop: () => void };
  instance = new Cron(expr, () => runCronFire(job, instance)) as unknown as { stop: () => void };
  activeJobs.set(job.id, instance);
}

/** Startup catch-up (CC `findMissedTasks` / Hermes `get_due_jobs` fast-forward
 *  parity): a tick that was scheduled while the process was down fires ONCE on
 *  boot instead of being silently lost. Bounded — never replays every missed
 *  occurrence. Uses croner's `previous()`: if the last scheduled run is newer
 *  than the last fire (or the job's creation, for a never-fired job), that
 *  tick was missed. */
async function fireIfMissed(job: CronJob): Promise<void> {
  if (!job.enabled) return;
  const expr = job.cron.trim().split(/\s+/).length === 5 ? '0 ' + job.cron.trim() : job.cron;
  let prev: Date | null = null;
  try {
    prev = new Cron(expr, () => {}).previous();
  } catch {
    return;
  }
  if (!prev) return;
  const last = await readLastFired(job.id);
  const reference = last ?? job.createdAt;
  if (reference < prev.getTime()) {
    log.info({ job: job.name, id: job.id, missedAt: prev.toISOString() }, 'catch-up fire');
    await runCronFire(job);
  }
}

/** Hermes `_normalize_workdir` parity (jobs.py:1105-1135): a cron workdir must
 *  be an absolute existing directory — a relative path would anchor the job's
 *  bash/read/write tools to an ambiguous cwd and silently run in the wrong
 *  place. Throws on invalid input. */
async function assertValidWorkdir(wd: string): Promise<void> {
  if (!isAbsolute(wd)) throw new Error(`cron workdir must be an absolute path (got "${wd}")`);
  let st;
  try {
    st = await stat(wd);
  } catch {
    throw new Error(`cron workdir does not exist: "${wd}"`);
  }
  if (!st.isDirectory()) throw new Error(`cron workdir is not a directory: "${wd}"`);
}

/** Load persisted jobs and schedule enabled ones, then catch up any tick that
 *  was due while the process was down. */
export async function initCron(callback?: CronCallback): Promise<void> {
  if (callback) onCronTrigger = callback;
  await ensureDir();
  // History dir sits next to job configs but is layout-distinct (JSONL,
  // not JSON), so the file watcher at the bottom of this module
  // naturally ignores it.
  await mkdir(HISTORY_DIR, { recursive: true });
  await mkdir(STATE_DIR, { recursive: true }).catch(() => undefined);
  startCronWatcher();
  const files = (await readdir(CRON_DIR)).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    try {
      const raw = JSON.parse(await readFile(join(CRON_DIR, file), 'utf-8'));
      // Strip stale legacy fields — results now live in NeoMemory
      delete raw.history;
      delete raw.lastRunAt;
      delete raw.lastResult;
      const job: CronJob = raw;
      // Purge expired recurring jobs at startup (Hermes recurring-TTL parity).
      if (job.expiresAt && Date.now() >= job.expiresAt) {
        try {
          await unlink(jobPath(job.id)).catch(() => undefined);
        } catch {}
        log.info({ job: job.name, id: job.id }, 'startup purge — recurring job expired');
        continue;
      }
      await saveJob(job); // persist cleaned version
      await scheduleJob(job);
      await fireIfMissed(job);
    } catch {}
  }
}

export async function listCronJobs(): Promise<CronJob[]> {
  await ensureDir();
  const files = (await readdir(CRON_DIR)).filter((f) => f.endsWith('.json'));
  const out: CronJob[] = [];
  for (const f of files) {
    try {
      out.push(JSON.parse(await readFile(join(CRON_DIR, f), 'utf-8')) as CronJob);
    } catch {}
  }
  return out;
}

/** Next scheduled fire for a job (croner `next()`), or null when the
 *  expression has no future occurrence. */
export function cronNextRun(job: CronJob): Date | null {
  const expr = job.cron.trim().split(/\s+/).length === 5 ? '0 ' + job.cron.trim() : job.cron;
  try {
    return new Cron(expr, () => {}).next() ?? null;
  } catch {
    return null;
  }
}

/** Human-readable next-run label (Hermes schedule-preview parity): a relative
 *  "in Nm/Nh" for near fires, an absolute timestamp past a day. */
export function cronNextRunLabel(job: CronJob): string {
  const next = cronNextRun(job);
  if (!next) return '—';
  const diff = next.getTime() - Date.now();
  if (diff < 60_000) return 'in <1m';
  if (diff < 3_600_000) return `in ${Math.round(diff / 60_000)}m`;
  if (diff < 86_400_000) return `in ${Math.round(diff / 3_600_000)}h`;
  return next.toISOString().slice(0, 16).replace('T', ' ');
}

export async function getCronJob(id: string): Promise<CronJob | undefined> {
  try {
    return JSON.parse(await readFile(jobPath(id), 'utf-8')) as CronJob;
  } catch {
    return undefined;
  }
}

/** In-place update of an existing cron job. Preserves id and createdAt,
 *  and crucially does NOT touch the history file (`cron/history/<id>.jsonl`)
 *  or the cron's scratch session — those survive every save. The previous
 *  remove+add pattern silently wiped both and minted a new id on every edit. */
export async function updateCronJob(
  id: string,
  patch: Partial<Omit<CronJob, 'id' | 'createdAt'>>
): Promise<CronJob | null> {
  const existing = await getCronJob(id);
  if (!existing) return null;
  if (patch.workdir) await assertValidWorkdir(patch.workdir);
  const next: CronJob = { ...existing, ...patch, id: existing.id, createdAt: existing.createdAt };
  await mkdir(CRON_DIR, { recursive: true });
  await writeFile(jobPath(id), JSON.stringify(next, null, 2));
  await scheduleJob(next);
  return next;
}

export async function addCronJob(
  name: string,
  cron: string,
  task: string,
  sessionId: string,
  opts: { runOnce?: boolean; enabled?: boolean; workdir?: string; permanent?: boolean } = {}
): Promise<string> {
  if (opts.workdir) await assertValidWorkdir(opts.workdir);
  // Hermes MAX_JOBS parity — refuse past the cap so the cron dir can't grow
  // unbounded. Count excludes runOnce jobs already due for deletion.
  const existing = await listCronJobs();
  if (existing.length >= MAX_CRON_JOBS) {
    throw new Error(`cron job limit reached (${MAX_CRON_JOBS}) — remove an existing job first`);
  }
  const id = `cron_${crypto.randomUUID()}`;
  const workdir = opts.workdir ?? (await getSessionCwd(sessionId).catch(() => undefined)) ?? process.cwd();
  const recurring = !(opts.runOnce ?? false);
  const job: CronJob = {
    id: id,
    name: name.trim(),
    cron: cron.trim(),
    task: task.trim(),
    sessionId,
    enabled: opts.enabled ?? true,
    runOnce: opts.runOnce ?? false,
    workdir,
    // Hermes recurring-TTL parity: a non-permanent recurring job auto-expires
    // after 7 days; runOnce + permanent jobs are exempt.
    permanent: opts.permanent ?? (opts.runOnce ? true : false),
    ...(recurring && !opts.permanent ? { expiresAt: Date.now() + RECURRING_TTL_MS } : {}),
    createdAt: Date.now(),
  };

  await saveJob(job);
  await scheduleJob(job);
  return id;
}

export async function toggleCronJob(id: string, enabled: boolean): Promise<CronJob | null> {
  const job = await getCronJob(id);
  if (!job) return null;
  job.enabled = enabled;
  await saveJob(job);
  await scheduleJob(job);
  return job;
}

export function stopAllCron(): number {
  let count = 0;
  for (const [id, instance] of activeJobs) {
    instance.stop();
    activeJobs.delete(id);
    count++;
  }
  return count;
}

export async function removeCronJob(id: string): Promise<void> {
  const instance = activeJobs.get(id);
  if (instance) {
    instance.stop();
    activeJobs.delete(id);
  }
  await unlink(jobPath(id)).catch(() => undefined);
  // History file lives in a subdir — unlink it here so a removed job
  // doesn't leave an orphan pointing at a deleted job.
  await unlink(historyFile(id)).catch(() => undefined);
}

// --- File watcher: keep cron in sync with job.json files ---
let watcherStarted = false;
function startCronWatcher() {
  if (watcherStarted) return;
  watcherStarted = true;
  void ensureDir();
  // Throttle reload-per-file: if the same filename keeps firing inside
  // `RELOAD_COOLDOWN_MS`, drop the extras. fs.watch on Windows emits
  // multiple change events per atomic-rename write and per cron-handler
  // bounce; without this the log fills with "file changed — reloaded"
  // even though no real change happened.
  const lastReloadAt = new Map<string, number>();
  const RELOAD_COOLDOWN_MS = 5000;
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  watch(CRON_DIR, (eventType, filename) => {
    if (!filename || extname(filename) !== '.json') return;
    const id = filename.replace('.json', '');
    const existing = debounceTimers.get(filename);
    if (existing) clearTimeout(existing);
    debounceTimers.set(
      filename,
      setTimeout(async () => {
        debounceTimers.delete(filename);
        const path = jobPath(id);
        if (!(await pathExists(path))) {
          const instance = activeJobs.get(id);
          // Don't yank a fire mid-invoke — croner's isRunning() is true while
          // the task body executes. The cron is stopped (won't re-fire).
          const midFire = !!(
            instance &&
            typeof (instance as any).isRunning === 'function' &&
            (instance as any).isRunning()
          );
          if (instance) {
            instance.stop();
            activeJobs.delete(id);
          }
          await unlink(historyFile(id)).catch(() => undefined);
          log.info({ filename, midFire }, 'cron file deleted — stopped');
          return;
        }
        const last = lastReloadAt.get(filename) ?? 0;
        if (Date.now() - last < RELOAD_COOLDOWN_MS) return;
        lastReloadAt.set(filename, Date.now());
        try {
          const job: CronJob = JSON.parse(await readFile(path, 'utf-8'));
          if (!job.cron || !job.name) return;
          await scheduleJob(job);
          log.info({ filename }, 'cron file changed — reloaded');
        } catch {}
      }, 200)
    );
  });
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

// --- Process exit cleanup ---
function cleanup() {
  const count = stopAllCron();
  if (count > 0) console.log(`[Cron] Stopped ${count} job(s) on exit`);
}
// onceProcessOn dedupes across reloads / `serve` re-entry — raw
// process.on here would stack listeners and trip MaxListeners=10.
onceProcessOn('cron', 'beforeExit', cleanup);
onceProcessOn('cron', 'SIGINT', cleanup);
onceProcessOn('cron', 'SIGTERM', cleanup);
onceProcessOn('cron', 'SIGHUP', cleanup);
