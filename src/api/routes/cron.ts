// Cron Jobs — list / create / update / delete / run / toggle.

import { Hono } from "hono";
import { z } from "zod";
import { join } from "path";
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
import { getActiveSessionId } from "@/services/sessions.js";
import { getLuckyDir } from "@/config/index.js";
import { cachedJsonString, invalidate } from "@/services/cache.js";
import logger from "@/utils/logger.js";

const log = logger("cron-route");
const CRON_DIR = join(getLuckyDir(), "cron");
const LIST_KEY = "cron:list";

const app = new Hono();

app.get("/", async (c) => {
  // readCronRuns is already mtime-cached inside cron.ts; the list+history
  // envelope is pre-serialised so per-poll cost is a string copy, not a
  // JSON.stringify of the full body. mtime-on-CRON_DIR handles invalidation
  // on every create / update / delete.
  const body = await cachedJsonString(LIST_KEY, [CRON_DIR], async () => {
    const jobs = await listCronJobs();
    const withRuns = await Promise.all(jobs.map(async (j) => ({ ...j, runs: await readCronRuns(j.id) })));
    return { jobs: withRuns };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

const CreateSchema = z.object({
  name: z.string().min(1),
  schedule: z.string().min(1),
  prompt: z.string().min(1),
  runOnce: z.boolean().optional(),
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
  invalidate(LIST_KEY);
  log.info({ name: parsed.data.name, id, sessionId }, "cron created");
  return c.json({ ok: true, id }, 201);
});

const UpdateSchema = z.object({
  name: z.string().min(1).optional(),
  schedule: z.string().min(1).optional(),
  prompt: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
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
  invalidate(LIST_KEY);
  return c.json({ ok: true, job: updated });
});

app.delete("/:id", (c) => {
  const id = c.req.param("id");
  try {
    removeCronJob(id);
    invalidate(LIST_KEY);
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
  invalidate(LIST_KEY);
  return c.json({ ok: true, job: updated });
});

export default app;
