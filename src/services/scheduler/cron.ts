/**
 * Cron service — croner-based scheduling with agent + NeoMemory integration.
 *
 *   chat → agent → cron → agent → chat:
 *   1. User/agent creates a cron job via |addCronJob| or the |cron_add| tool.
 *   2. When the cron fires, |onCronTrigger| calls the agent callback.
 *   3. The callback executes via cronInvoke() and stores result in NeoMemory.
 *   4. Results are persisted in NeoMemory with metadata { source: 'cron', jobName, jobId }.
 */
import { getLuckyDir } from "@/config/index.js";
import { watch } from "fs";
import { mkdir, readFile, writeFile, unlink, readdir, stat } from "fs/promises";
import { join, extname } from "path";
import { Cron } from "croner";
import { deleteSession, getSessionCwd } from "@/services/session/sessions.js";
import { cachedByMtimes } from "@/services/bootstrap/cache.js";
import { onceProcessOn } from "@/utils/logger.js";
import createLogger from "@/utils/logger.js";

const log = createLogger("cron");
const CRON_DIR = join(getLuckyDir(), "cron");
const HISTORY_DIR = join(CRON_DIR, "history");
/** Runtime killswitch — touch this file (`touch ~/.lucky/cron/.disabled`)
 *  to halt every scheduled job without unregistering them. The croner
 *  callback re-checks the file on every fire so toggling the killswitch
 *  is live (no cron restart needed). The TUI status bar reads the same
 *  flag so the user can see the disabled state. */
const KILLSWITCH_PATH = join(CRON_DIR, ".disabled");
export async function isCronKillswitchOn(): Promise<boolean> {
  try { await stat(KILLSWITCH_PATH); return true; } catch { return false; }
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
    await writeFile(file, JSON.stringify(run) + "\n", { flag: "a" });
    const text = await readFile(file, "utf-8");
    const lines = text.split("\n").filter(Boolean);
    if (lines.length > 200) await writeFile(file, lines.slice(-150).join("\n") + "\n");
  } catch (e: any) {
    log.error({ err: e?.message ?? String(e), jobId }, "appendCronRun failed");
  }
}

/** Read the most recent N runs (newest first) from the history file.
 *  mtime-cached so the cron list endpoint doesn't re-parse on every
 *  poll; cleared by appendCronRun's mtime bump. */
export async function readCronRuns(jobId: string, limit = 50): Promise<CronRun[]> {
  const file = historyFile(jobId);
  return cachedByMtimes(`cronRuns:${jobId}`, [file], async () => {
    try {
      const text = (await readFile(file, "utf-8")).trim();
      if (!text) return [];
      const lines = text.split("\n").filter(Boolean);
      return lines.slice(-limit).reverse().map((l) => { try { return JSON.parse(l) as CronRun; } catch { return null; } }).filter(Boolean) as CronRun[];
    } catch { return []; }
  });
}

export interface CronJob {
  id: string;
  name: string;
  cron: string;       // cron expression (5 or 6 fields)
  task: string;           // description / prompt for the agent
  sessionId: string;      // which session the trigger result belongs to
  enabled: boolean;
  runOnce?: boolean;      // delete after first execution
  workdir?: string;       // absolute anchor dir captured at creation
  createdAt: number;
}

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
 *  history record, one scratch-session lifecycle, one deleteSession
 *  fire (runOnce or removeCronJob). */
export async function triggerCronNow(id: string): Promise<string | null> {
  const job = await getCronJob(id);
  if (!job || !onCronTrigger) return null;
  return onCronTrigger(job);
}

async function ensureDir() {
  await mkdir(CRON_DIR, { recursive: true });
}

function jobPath(id: string): string { return join(CRON_DIR, `${id}.json`); }

async function saveJob(job: CronJob): Promise<void> {
  await ensureDir();
  await writeFile(jobPath(job.id), JSON.stringify(job, null, 2));
}

async function scheduleJob(job: CronJob): Promise<void> {
  // Deschedule existing instance
  const existing = activeJobs.get(job.id);
  if (existing) existing.stop();

  if (!job.enabled) return;

  const expr = job.cron.trim().split(/\s+/).length === 5 ? "0 " + job.cron.trim() : job.cron;
  const instance = new Cron(expr, async () => {
    // Re-check the killswitch on every fire — a runtime touch of
    // .disabled skips this job without unscheduling it, so the next
    // process can pick it back up by deleting the file.
    if (await isCronKillswitchOn()) {
      log.debug({ job: job.name, id: job.id }, "skip — cron killswitch on");
      return;
    }
    log.info({ job: job.name, id: job.id }, "triggered");
    try {
      if (onCronTrigger) await onCronTrigger(job);
    } catch (e: any) {
      log.error({ err: e.message, job: job.name, id: job.id }, "cron error");
    }
    if (job.runOnce) {
      (instance as any).stop();
      activeJobs.delete(job.id);
      await unlink(jobPath(job.id)).catch(() => undefined);
      // History file lives in cron/history/ (separate dir from session);
      // unlink it here so runOnce doesn't leave an orphan pointing at a
      // deleted job. The history is also gone if the user views the
      // session list — but runOnce jobs are gone from there too.
      await unlink(historyFile(job.id)).catch(() => undefined);
      await deleteSession(job.id).catch(() => undefined);
      log.info({ job: job.name, id: job.id }, "one-shot job removed");
    }
  });
  activeJobs.set(job.id, instance);
}

/** Load persisted jobs and schedule enabled ones. */
export async function initCron(callback?: CronCallback): Promise<void> {
  if (callback) onCronTrigger = callback;
  await ensureDir();
  // History dir sits next to job configs but is layout-distinct (JSONL,
  // not JSON), so the file watcher at the bottom of this module
  // naturally ignores it.
  await mkdir(HISTORY_DIR, { recursive: true });
  startCronWatcher();
  const files = (await readdir(CRON_DIR)).filter(f => f.endsWith(".json"));
  for (const file of files) {
    try {
      const raw = JSON.parse(await readFile(join(CRON_DIR, file), "utf-8"));
      // Strip stale legacy fields — results now live in NeoMemory
      delete raw.history;
      delete raw.lastRunAt;
      delete raw.lastResult;
      const job: CronJob = raw;
      await saveJob(job); // persist cleaned version
      await scheduleJob(job);
    } catch {}
  }
}

export async function listCronJobs(): Promise<CronJob[]> {
  await ensureDir();
  const files = (await readdir(CRON_DIR)).filter(f => f.endsWith(".json"));
  const out: CronJob[] = [];
  for (const f of files) {
    try { out.push(JSON.parse(await readFile(join(CRON_DIR, f), "utf-8")) as CronJob); } catch {}
  }
  return out;
}

export async function getCronJob(id: string): Promise<CronJob | undefined> {
  try { return JSON.parse(await readFile(jobPath(id), "utf-8")) as CronJob; } catch { return undefined; }
}

/** In-place update of an existing cron job. Preserves id and createdAt,
 *  and crucially does NOT touch the history file (`cron/history/<id>.jsonl`)
 *  or the cron's scratch session — those survive every save. The previous
 *  remove+add pattern silently wiped both and minted a new id on every edit. */
export async function updateCronJob(id: string, patch: Partial<Omit<CronJob, "id" | "createdAt">>): Promise<CronJob | null> {
  const existing = await getCronJob(id);
  if (!existing) return null;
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
  opts: { runOnce?: boolean; enabled?: boolean; workdir?: string } = {},
): Promise<string> {
  const id = `cron_${crypto.randomUUID()}`;
  const workdir = opts.workdir ?? (await getSessionCwd(sessionId).catch(() => undefined)) ?? process.cwd();
  const job: CronJob = {
    id: id,
    name: name.trim(),
    cron: cron.trim(),
    task: task.trim(),
    sessionId,
    enabled: opts.enabled ?? true,
    runOnce: opts.runOnce ?? false,
    workdir,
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
  if (instance) { instance.stop(); activeJobs.delete(id); }
  await unlink(jobPath(id)).catch(() => undefined);
  // History file lives in a subdir — unlink it here so a removed job
  // doesn't leave an orphan pointing at a deleted job.
  await unlink(historyFile(id)).catch(() => undefined);
  await deleteSession(id);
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
    if (!filename || extname(filename) !== ".json") return;
    const id = filename.replace(".json", "");
    const existing = debounceTimers.get(filename);
    if (existing) clearTimeout(existing);
    debounceTimers.set(filename, setTimeout(async () => {
      debounceTimers.delete(filename);
      const path = jobPath(id);
      if (!(await pathExists(path))) {
        const instance = activeJobs.get(id);
        // Don't yank the scratch session out from under a fire mid-invoke —
        // croner's isRunning() is true while the task body executes. The cron
        // is stopped (won't re-fire); the scratch is left for the in-flight
        // fire to finish and write back, per "don't interrupt a running task".
        const midFire = !!(instance && typeof (instance as any).isRunning === "function" && (instance as any).isRunning());
        if (instance) { instance.stop(); activeJobs.delete(id); }
        await unlink(historyFile(id)).catch(() => undefined);
        if (!midFire) await deleteSession(id).catch(() => undefined);
        log.info({ filename, midFire }, "cron file deleted — stopped");
        return;
      }
      const last = lastReloadAt.get(filename) ?? 0;
      if (Date.now() - last < RELOAD_COOLDOWN_MS) return;
      lastReloadAt.set(filename, Date.now());
      try {
        const job: CronJob = JSON.parse(await readFile(path, "utf-8"));
        if (!job.cron || !job.name) return;
        await scheduleJob(job);
        log.info({ filename }, "cron file changed — reloaded");
      } catch {}
    }, 200));
  });
}

async function pathExists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

// --- Process exit cleanup ---
function cleanup() {
  const count = stopAllCron();
  if (count > 0) console.log(`[Cron] Stopped ${count} job(s) on exit`);
}
// onceProcessOn dedupes across reloads / `serve` re-entry — raw
// process.on here would stack listeners and trip MaxListeners=10.
onceProcessOn("cron", "beforeExit", cleanup);
onceProcessOn("cron", "SIGINT", cleanup);
onceProcessOn("cron", "SIGTERM", cleanup);
onceProcessOn("cron", "SIGHUP", cleanup);
