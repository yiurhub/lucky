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
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync, watch } from "fs";
import { join, extname } from "path";
import { Cron } from "croner";
import { deleteSession } from "@/services/sessions.js";
import { onceProcessOn, captureBootLog } from "@/utils/logger.js";
import createLogger from "@/utils/logger.js";

const log = createLogger("cron");
const CRON_DIR = join(getLuckyDir(), "cron");

export interface CronJob {
  id: string;
  name: string;
  cron: string;       // cron expression (5 or 6 fields)
  task: string;           // description / prompt for the agent
  sessionId: string;      // which session the trigger result belongs to
  enabled: boolean;
  runOnce?: boolean;      // delete after first execution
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

function ensureDir() {
  if (!existsSync(CRON_DIR)) mkdirSync(CRON_DIR, { recursive: true });
}

function jobPath(id: string): string { return join(CRON_DIR, `${id}.json`); }

function saveJob(job: CronJob) {
  ensureDir();
  writeFileSync(jobPath(job.id), JSON.stringify(job, null, 2));
}

async function scheduleJob(job: CronJob): Promise<void> {
  // Deschedule existing instance
  const existing = activeJobs.get(job.id);
  if (existing) existing.stop();

  if (!job.enabled) return;

  const expr = job.cron.trim().split(/\s+/).length === 5 ? "0 " + job.cron.trim() : job.cron;
  const instance = new Cron(expr, async () => {
    log.info({ job: job.name, id: job.id }, "triggered");
    try {
      if (onCronTrigger) await onCronTrigger(job);
    } catch (e: any) {
      log.error({ err: e.message, job: job.name, id: job.id }, "cron error");
    }
    if (job.runOnce) {
      (instance as any).stop();
      activeJobs.delete(job.id);
      try { unlinkSync(jobPath(job.id)); } catch {}
      await deleteSession(job.id).catch(() => undefined);
      log.info({ job: job.name, id: job.id }, "one-shot job removed");
    }
  });
  activeJobs.set(job.id, instance);
}

/** Load persisted jobs and schedule enabled ones. */
export async function initCron(callback?: CronCallback): Promise<void> {
  if (callback) onCronTrigger = callback;
  ensureDir();
  startCronWatcher();
  const files = readdirSync(CRON_DIR).filter(f => f.endsWith(".json"));
  for (const file of files) {
    try {
      const raw = JSON.parse(readFileSync(join(CRON_DIR, file), "utf-8"));
      // Strip stale legacy fields — results now live in NeoMemory
      delete raw.history;
      delete raw.lastRunAt;
      delete raw.lastResult;
      const job: CronJob = raw;
      saveJob(job); // persist cleaned version
      await scheduleJob(job);
    } catch {}
  }
}

export async function listCronJobs(): Promise<CronJob[]> {
  ensureDir();
  const files = readdirSync(CRON_DIR).filter(f => f.endsWith(".json"));
  return files.map(f => {
    try { return JSON.parse(readFileSync(join(CRON_DIR, f), "utf-8")) as CronJob; } catch { return null!; }
  }).filter(Boolean);
}

export function getCronJob(id: string): CronJob | undefined {
  try { return JSON.parse(readFileSync(jobPath(id), "utf-8")) as CronJob; } catch { return undefined; }
}

export async function addCronJob(
  name: string,
  cron: string,
  task: string,
  sessionId: string,
  opts: { runOnce?: boolean; enabled?: boolean } = {},
): Promise<string> {
  const id = `cron_${crypto.randomUUID()}`;
  const job: CronJob = {
    id: id,
    name: name.trim(),
    cron: cron.trim(),
    task: task.trim(),
    sessionId,
    enabled: opts.enabled ?? true,
    runOnce: opts.runOnce ?? false,
    createdAt: Date.now(),
  };

  saveJob(job);
  await scheduleJob(job);
  return id;
}

export async function toggleCronJob(id: string, enabled: boolean): Promise<CronJob | null> {
  const job = getCronJob(id);
  if (!job) return null;
  job.enabled = enabled;
  saveJob(job);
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
  try { unlinkSync(jobPath(id)); } catch {}
  await deleteSession(id);
}

// --- File watcher: keep cron in sync with job.json files ---
let watcherStarted = false;
function startCronWatcher() {
  if (watcherStarted) return;
  watcherStarted = true;
  ensureDir();
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  watch(CRON_DIR, (eventType, filename) => {
    if (!filename || extname(filename) !== ".json") return;
    const id = filename.replace(".json", "");
    // Debounce: Windows may fire multiple events per operation
    const existing = debounceTimers.get(filename);
    if (existing) clearTimeout(existing);
    debounceTimers.set(filename, setTimeout(async () => {
      debounceTimers.delete(filename);
      const path = jobPath(id);
      if (!existsSync(path)) {
        // File deleted externally — stop cron
        const instance = activeJobs.get(id);
        if (instance) { instance.stop(); activeJobs.delete(id); }
        await deleteSession(id).catch(() => undefined);
        captureBootLog("cron", `file deleted: ${filename} — cron stopped`);
        return;
      }
      // File modified externally — reload and reschedule
      try {
        const job: CronJob = JSON.parse(readFileSync(path, "utf-8"));
        if (!job.cron || !job.name) return;
        await scheduleJob(job);
        captureBootLog("cron", `file changed: ${filename} — reloaded`);
      } catch {}
    }, 200));
  });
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
