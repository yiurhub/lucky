/**
 * Cron service — croner-based scheduling with agent integration.
 *
 *   chat → agent → cron → agent → chat:
 *   1. User/agent creates a cron job via |addCronJob| or the |cron_add| tool.
 *   2. When the cron fires, |onCronTrigger| is called with the task payload.
 *   3. The registered agent callback invokes invoke() for the owning session.
 *   4. The agent result is stored as a NeoMemory episode → chat can recall it.
 */
import { getLuckyDir, loadConfig } from "@/config/index.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from "fs";
import { join } from "path";
import { Cron } from "croner";

const CRON_DIR = join(getLuckyDir(), "cron");

export interface CronJob {
  id: string;
  name: string;
  schedule: string;       // cron expression (5 or 6 fields)
  task: string;           // description / prompt for the agent
  sessionId: string;      // which session the trigger result belongs to
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
  lastResult?: string;
  /** Full execution history — appended on every trigger. */
  history: Array<{ ts: number; result: string }>;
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

  const expr = job.schedule.trim().split(/\s+/).length === 5 ? "0 " + job.schedule.trim() : job.schedule;
  const instance = new Cron(expr, async () => {
    const now = Date.now();
    console.log(`[Cron] Triggered: ${job.name}`);
    let result: string;
    try {
      result = onCronTrigger ? await onCronTrigger(job) : "No executor";
    } catch (e: any) {
      result = `Error: ${e.message}`;
    }
    job.lastResult = result;
    job.lastRunAt = now;
    job.history.push({ ts: now, result });
    saveJob(job);
  });
  activeJobs.set(job.id, instance);
}

/** Load persisted jobs and schedule enabled ones. */
export async function initCron(callback?: CronCallback): Promise<void> {
  if (callback) onCronTrigger = callback;
  ensureDir();
  const files = readdirSync(CRON_DIR).filter(f => f.endsWith(".json"));
  for (const file of files) {
    try {
      const job: CronJob = JSON.parse(readFileSync(join(CRON_DIR, file), "utf-8"));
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

export async function addCronJob(definition: string, sessionId?: string): Promise<string> {
  const parts = definition.split("|");
  if (parts.length < 3) throw new Error("Format: name|schedule|task");

  const [name, schedule, task] = parts;
  const id = `cron_${Date.now().toString(36)}`;
  const job: CronJob = {
    id, name: name.trim(), schedule: schedule.trim(), task: task.trim(),
    sessionId: sessionId || loadConfig().defaults?.persona || "main",
    enabled: true,
    createdAt: Date.now(),
    history: [],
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

export async function removeCronJob(id: string): Promise<void> {
  const instance = activeJobs.get(id);
  if (instance) { instance.stop(); activeJobs.delete(id); }
  try { unlinkSync(jobPath(id)); } catch {}
}
