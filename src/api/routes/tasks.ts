// Tasks — list / retry.
//
// Backed by `@/services/task.ts`. The live2d Agents panel reads
// tasks here to populate the Task History timeline; the `cron:run`
// endpoint creates a task we can also retry.

import { Hono } from "hono";
import { z } from "zod";
import { listAllTasks, executeTask, getTask } from "@/services/task.js";
import logger from "@/utils/logger.js";

const log = logger("tasks-route");

const app = new Hono();

app.get("/", async (c) => {
  const limit = Number(c.req.query("limit") ?? 50);
  const since = c.req.query("since") ? Number(c.req.query("since")) : undefined;
  let tasks = await listAllTasks();
  if (since !== undefined) tasks = tasks.filter((t) => t.createdAt >= since);
  return c.json({ tasks: tasks.slice(0, limit) });
});

const RetrySchema = z.object({
  id: z.string().min(1),
});

app.post("/retry", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = RetrySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const original = getTask(parsed.data.id);
  if (!original) return c.json({ error: "Not found" }, 404);
  // Reset to pending and re-execute.
  const retried = await executeTask(parsed.data.id);
  log.info({ id: parsed.data.id }, "task retried");
  return c.json(retried ?? { error: "Retry failed" }, retried ? 200 : 500);
});

export default app;
