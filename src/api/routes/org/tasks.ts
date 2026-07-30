// Tasks — list / retry.
// Backed by `@/services/task.ts` which keeps an in-memory taskIndex
// rebuilt from disk on first read. The route wraps the list with an
// mtime cache so the Agents panel's polling cadence doesn't re-parse
// every task JSON per paint.

import { Hono } from "hono";
import { z } from "zod";
import { join } from "path";
import { listAllTasks, executeTask, getTask } from "@/services/scheduler/task.js";
import { cachedJsonString } from "@/services/bootstrap/cache.js";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("tasks-route");
const TASKS_DIR = join(getLuckyDir(), "tasks");
const LIST_KEY = "tasks:list";

const app = new Hono();

app.get("/", async (c) => {
  const limit = Number(c.req.query("limit") ?? 50);
  const since = c.req.query("since") ? Number(c.req.query("since")) : -Infinity;
  const cacheKey = `${LIST_KEY}:${limit}:${since}`;
  const body = await cachedJsonString(cacheKey, [TASKS_DIR], async () => {
    let tasks = await listAllTasks();
    if (since !== -Infinity) tasks = tasks.filter((t) => t.createdAt >= since);
    return { tasks: tasks.slice(0, limit) };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

const RetrySchema = z.object({ id: z.string().min(1) });

app.post("/retry", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = RetrySchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const original = getTask(parsed.data.id);
  if (!original) return c.json({ error: "Not found" }, 404);
  const retried = await executeTask(parsed.data.id);
  log.info({ id: parsed.data.id }, "task retried");
  return c.json(retried ?? { error: "Retry failed" }, retried ? 200 : 500);
});

// Aggregate stats across all tasks. taskIndex is in-memory + write-through, so
// the fresh data already lives in memory and the cache only short-circuits JSON
// serialisation. Keyed off every task file's mtime, not TASKS_DIR — a usage
// capture / status transition rewrites an existing file inside an existing
// session subdir, which never bumps the grandparent dir's mtime, so a dir key
// would freeze the totals the instant usage lands.
app.get("/stats", async (c) => {
  const all = await listAllTasks();
  const files = all.map((t) => join(TASKS_DIR, t.sessionId, `${t.id}.json`));
  const body = await cachedJsonString("tasks:stats", files, async () => {
    const { getTaskStats } = await import("@/services/scheduler/task.js");
    const tasks = await listAllTasks();
    let totalCost = 0;
    let totalTokens = 0;
    let tasksWithUsage = 0;
    for (const t of tasks) {
      if (t.status === "completed" && t.usage) {
        tasksWithUsage++;
        totalCost += t.usage.cost ?? 0;
        totalTokens += t.usage.input + t.usage.output;
      }
    }
    return { ...(await getTaskStats()), totalCost, totalTokens, tasksWithUsage };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

export default app;
