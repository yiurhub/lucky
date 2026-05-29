import { getLuckyDir } from "@/config/index.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import { join } from "path";

const CRON_DIR = join(getLuckyDir(), "cron");

interface CronJob {
  id: string;
  name: string;
  schedule: string;
  task: string;
  enabled: boolean;
}

const jobs: Map<string, any> = new Map();

export async function initCron(): Promise<void> {
  if (!existsSync(CRON_DIR)) {
    mkdirSync(CRON_DIR, { recursive: true });
  }

  // Load existing cron jobs
  const files = readdirSync(CRON_DIR).filter((f) => f.endsWith(".json"));
  for (const file of files) {
    const jobData = JSON.parse(readFileSync(join(CRON_DIR, file), "utf-8"));
    if (jobData.enabled) {
      scheduleCronJob(jobData);
    }
  }
}

async function scheduleCronJob(job: CronJob): Promise<void> {
  try {
    // @ts-expect-error croner types resolution issue
    const { Cron } = await import("croner");
    const schedule = job.schedule.trim().split(" ").length === 5 ? "0 " + job.schedule.trim() : job.schedule;
    const cron = new Cron(schedule, async () => {
      console.log(`[Cron] Executing: ${job.name}`);
    });

    jobs.set(job.id, cron);
  } catch (error) {
    console.error(`Failed to schedule cron job ${job.id}:`, error);
  }
}

export async function listCronJobs(): Promise<CronJob[]> {
  if (!existsSync(CRON_DIR)) {
    return [];
  }

  const files = readdirSync(CRON_DIR).filter((f) => f.endsWith(".json"));
  return files.map((file) =>
    JSON.parse(readFileSync(join(CRON_DIR, file), "utf-8"))
  );
}

export async function addCronJob(definition: string): Promise<string> {
  const parts = definition.split("|");
  if (parts.length < 3) {
    throw new Error("Invalid cron definition. Format: name|schedule|task");
  }

  const [name, schedule, task] = parts;
  const id = `job_${Date.now()}`;

  const job: CronJob = {
    id,
    name,
    schedule,
    task,
    enabled: true,
  };

  if (!existsSync(CRON_DIR)) {
    mkdirSync(CRON_DIR, { recursive: true });
  }

  writeFileSync(join(CRON_DIR, `${id}.json`), JSON.stringify(job, null, 2));
  await scheduleCronJob(job);

  return id;
}

export async function removeCronJob(id: string): Promise<void> {
  const jobFile = join(CRON_DIR, `${id}.json`);
  if (existsSync(jobFile)) {
    const { unlinkSync } = await import("fs");
    unlinkSync(jobFile);
  }

  const cron = jobs.get(id);
  if (cron) {
    cron.stop();
    jobs.delete(id);
  }
}