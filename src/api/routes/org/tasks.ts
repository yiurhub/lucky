// Tasks — list / stats.
// CC-parity todo list backed by `@/services/scheduler/task.ts`. Tasks are
// tracking entries only (no background execution), so the route is read-only:
// list + aggregate stats. The in-memory index is rebuilt from disk on first
// read; the route wraps the list with an mtime cache.

import { Hono } from "hono";
import { join } from "path";
import { listAllTasks } from "@/services/scheduler/task.js";
import { cachedJsonString } from "@/services/bootstrap/cache.js";
import { getLuckyDir } from "@/config/index.js";

const TASKS_DIR = join(getLuckyDir(), "tasks");
const LIST_KEY = "tasks:list";

const app = new Hono();

app.get("/", async (c) => {
  const limit = Number(c.req.query("limit") ?? 50);
  const since = c.req.query("since") ? Number(c.req.query("since")) : -Infinity;
  const sessionId = c.req.query("sessionId") || undefined;
  const cacheKey = `${LIST_KEY}:${limit}:${since}:${sessionId ?? ""}`;
  const body = await cachedJsonString(cacheKey, [TASKS_DIR], async () => {
    let tasks = await listAllTasks(sessionId);
    if (since !== -Infinity) tasks = tasks.filter((t) => t.createdAt >= since);
    const sliced = tasks.slice(0, limit);
    // Hermes api_server.py:3278 pagination shape: {object:"list", data, limit,
    // offset, has_more}. `tasks` kept as a legacy key for backward compat.
    return { object: "list", data: sliced, tasks: sliced, limit, offset: 0, has_more: tasks.length > limit };
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

// Aggregate stats across all tasks. The index is in-memory + write-through, so
// the fresh data already lives in memory and the cache only short-circuits JSON
// serialisation. Keyed off every task file's mtime, not TASKS_DIR — a status
// transition rewrites an existing file inside an existing session subdir, which
// never bumps the grandparent dir's mtime.
app.get("/stats", async (c) => {
  const all = await listAllTasks();
  const files = all.map((t) => join(TASKS_DIR, t.sessionId, `${t.id}.json`));
  const body = await cachedJsonString("tasks:stats", files, async () => {
    const { getTaskStats } = await import("@/services/scheduler/task.js");
    return getTaskStats();
  });
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

export default app;
