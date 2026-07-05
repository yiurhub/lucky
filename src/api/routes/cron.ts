// Cron Jobs — list / create / update / delete / run / toggle.
//
// Backed by `@/services/cron.ts` which uses node-cron under the
// hood. Each cron entry maps to a Task that fires on schedule.

import { Hono } from "hono";
import { z } from "zod";
import {
  listCronJobs,
  addCronJob,
  updateCronJob,
  toggleCronJob,
  removeCronJob,
  getCronJob,
  readCronRuns,
  triggerCronNow,
} from "@/services/cron.js";
import { executeTask, createTask, getTask } from "@/services/task.js";
import { getActiveSessionId } from "@/services/sessions.js";
import logger from "@/utils/logger.js";

const log = logger("cron-route");

const app = new Hono();

app.get("/", async (c) => {
  const jobs = await listCronJobs();
  // Embed per-job run history in the list response so the cron-detail
  // modal opens with zero extra round-trips. readCronRuns is mtime-
  // cached, so N jobs cost N cache hits after the first request.
  const withRuns = await Promise.all(jobs.map(async (j) => ({ ...j, runs: await readCronRuns(j.id) })));
  return c.json({ jobs: withRuns });
});

const CreateSchema = z.object({
  name: z.string().min(1),
  schedule: z.string().min(1),  // 5-field cron
  prompt: z.string().min(1),
  runOnce: z.boolean().optional(),
  /** Target session for the cron trigger. When omitted, falls back
   *  to the active session (or "main" if none). Stored on the job
   *  and read at fire time by the task that mirrors the cron's
   *  prompt — this decides which persona / history the agent runs
   *  against when the cron ticks. */
  sessionId: z.string().min(1).optional(),
});

app.post("/", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = CreateSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const sessionId = parsed.data.sessionId ?? getActiveSessionId() ?? "main";
  const id = await addCronJob(
    parsed.data.name,
    parsed.data.schedule,
    parsed.data.prompt,
    sessionId,
    { runOnce: parsed.data.runOnce },
  );
  log.info({ name: parsed.data.name, id, sessionId }, "cron created");
  return c.json({ ok: true, id }, 201);
});

const UpdateSchema = z.object({
  name: z.string().min(1).optional(),
  schedule: z.string().min(1).optional(),
  prompt: z.string().min(1).optional(),
  /** Optional re-targeting. Omit to keep the existing session. */
  sessionId: z.string().min(1).optional(),
  /** Optional flag overrides; omit to keep the existing value. */
  enabled: z.boolean().optional(),
  runOnce: z.boolean().optional(),
});

app.put("/:id", async (c) => {
  const id = c.req.param("id");
  const raw = await c.req.json().catch(() => ({}));
  const parsed = UpdateSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const updated = await updateCronJob(id, {
    name: parsed.data.name,
    cron: parsed.data.schedule,
    task: parsed.data.prompt,
    sessionId: parsed.data.sessionId,
    enabled: parsed.data.enabled,
    runOnce: parsed.data.runOnce,
  });
  if (!updated) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true, job: updated });
});

app.delete("/:id", (c) => {
  const id = c.req.param("id");
  try {
    removeCronJob(id);
    return c.json({ ok: true });
  } catch {
    return c.json({ error: "Not found" }, 404);
  }
});

app.post("/:id/run", async (c) => {
  const id = c.req.param("id");
  const job = getCronJob(id);
  if (!job) return c.json({ error: "Not found" }, 404);
  try {
    const result = await triggerCronNow(id);
    if (result === null) return c.json({ error: "No cron callback registered" }, 503);
    return c.json({ ok: true, text: result });
  } catch (e: any) {
    return c.json({ error: e?.message ?? "Execution failed" }, 500);
  }
});

app.post("/:id/toggle", async (c) => {
  const id = c.req.param("id");
  const raw = await c.req.json().catch(() => ({}));
  const enabled = typeof raw === "object" && raw && "enabled" in raw ? Boolean((raw as { enabled: unknown }).enabled) : false;
  const updated = await toggleCronJob(id, enabled);
  if (!updated) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true, job: updated });
});

export default app;
