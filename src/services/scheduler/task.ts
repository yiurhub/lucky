/**
 * Task service — file-based JSON persistence with data-driven state machine,
 * deeply integrated with LangChain sessions.
 *
 *   chat → agent → task_create → agent execute → task_complete → chat:
 *   1. User/agent creates a task via |createTask| or |task_add| tool.
 *   2. Task executes immediately via the registered executor callback.
 *   3. Results flow back into session conversation + NeoMemory + TUI event.
 *
 *   Tasks persist at ~/.lucky/tasks/{sessionId}/{taskId}.json
 *
 *   LangChain RunnableConfig is the canonical way to pass session context:
 *     config.configurable.sessionId → task scope
 *     config.configurable.thread_id  → stored in task metadata for traceability
 */
import { join } from "path";
import { mkdir, readFile, writeFile, readdir, access } from "fs/promises";
import { z } from "zod";
import type { RunnableConfig } from "@langchain/core/runnables";
import { getLuckyDir } from "@/config/index.js";
import { deleteSession, getSessionCwd } from "@/services/session/sessions.js";

// ─── State ──────────────────────────────────────────────────────────

export const TaskStatusValues = ["pending", "running", "paused", "completed", "failed", "cancelled"] as const;
export type TaskStatus = (typeof TaskStatusValues)[number];

export const TaskSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  status: z.enum(TaskStatusValues),
  sessionId: z.string(),
  threadId: z.string().optional(),
  cwd: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  completedAt: z.number().optional(),
  result: z.string().optional(),
  metadata: z.record(z.any()),
  usage: z.object({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number().optional(),
    cacheWrite: z.number().optional(),
    cost: z.number().optional(),
  }).optional(),
});

export type Task = z.infer<typeof TaskSchema>;

// ─── Transition table (data-driven) ─────────────────────────────────

type Command = "start" | "pause" | "resume" | "complete" | "fail" | "cancel";

const transitions: Record<TaskStatus, Partial<Record<Command, TaskStatus>>> = {
  pending:   { start: "running", cancel: "cancelled" },
  running:   { pause: "paused", complete: "completed", fail: "failed", cancel: "cancelled" },
  paused:    { resume: "pending", cancel: "cancelled" },
  completed: {},
  failed:    {},
  cancelled: {},
};

function applyTransition(task: Task, cmd: Command): Task {
  const next = transitions[task.status]?.[cmd];
  if (!next) return task;
  const patch: Partial<Task> = { status: next, updatedAt: Date.now() };
  if (next === "completed") patch.completedAt = Date.now();
  return { ...task, ...patch };
}

// ─── LangChain config ───────────────────────────────────────────────

function sessionIdFromConfig(config?: RunnableConfig): string {
  return (config?.configurable?.sessionId as string) || "main";
}

function threadIdFromConfig(config?: RunnableConfig): string | undefined {
  return config?.configurable?.thread_id as string | undefined;
}

// ─── File persistence: ~/.lucky/tasks/{sessionId}/{taskId}.json ─────

const TASKS_DIR = join(getLuckyDir(), "tasks");

function sessionDir(sid: string): string { return join(TASKS_DIR, sid); }

function taskFilePath(sid: string, tid: string): string { return join(sessionDir(sid), `${tid}.json`); }

async function ensureDir(dir: string): Promise<void> { await mkdir(dir, { recursive: true }); }

// In-memory index keyed by task id. Built once at startup (or first lookup)
// and kept current by write-through on every saveTask. Avoids the N+1
// readdirSync+JSON.parse+zod.parse that listTaskFiles / findTaskById used
// to do on every state transition. The on-disk JSON stays the source of
// truth — the index is rebuildable from disk via rebuildTaskIndex().
const taskIndex = new Map<string, Task>();
let indexBuilt = false;
let indexBuildPromise: Promise<void> | null = null;

async function rebuildTaskIndex(): Promise<void> {
  taskIndex.clear();
  if (!(await pathExists(TASKS_DIR))) return;
  try {
    const dirs = (await readdir(TASKS_DIR, { withFileTypes: true })).filter((x) => x.isDirectory());
    for (const d of dirs) {
      const dp = join(TASKS_DIR, d.name);
      try {
        const files = (await readdir(dp)).filter((x) => x.endsWith(".json"));
        for (const f of files) {
          try {
            const text = await readFile(join(dp, f), "utf-8");
            taskIndex.set(JSON.parse(text).id, TaskSchema.parse(JSON.parse(text)));
          } catch {}
        }
      } catch {}
    }
  } catch {}
}

async function ensureIndex(): Promise<void> {
  if (indexBuilt) return;
  if (indexBuildPromise) return indexBuildPromise;
  indexBuildPromise = rebuildTaskIndex().then(() => { indexBuilt = true; });
  return indexBuildPromise;
}

async function saveTask(task: Task): Promise<void> {
  await ensureDir(sessionDir(task.sessionId));
  await writeFile(taskFilePath(task.sessionId, task.id), JSON.stringify(task, null, 2));
  await ensureIndex();
  taskIndex.set(task.id, task);
}

async function loadTask(sid: string, id: string): Promise<Task | null> {
  try {
    return TaskSchema.parse(JSON.parse(await readFile(taskFilePath(sid, id), "utf-8")));
  } catch { return null; }
}

async function listTaskFiles(sessionId?: string): Promise<Task[]> {
  await ensureIndex();
  const all = [...taskIndex.values()];
  const filtered = sessionId ? all.filter((t) => t.sessionId === sessionId) : all;
  return filtered.sort((a, b) => b.createdAt - a.createdAt);
}

async function findTaskById(id: string): Promise<Task | null> {
  await ensureIndex();
  return taskIndex.get(id) ?? null;
}

// ─── Transition ─────────────────────────────────────────────────────

async function transitionTask(sid: string, id: string, cmd: Command): Promise<Task | null> {
  const task = await loadTask(sid, id);
  if (!task) return null;
  if (!transitions[task.status]?.[cmd]) return null;
  const next = applyTransition(task, cmd);
  await saveTask(next);
  return next;
}

async function pathExists(p: string): Promise<boolean> {
  try { await access(p); return true; } catch { return false; }
}

// ─── Public API ─────────────────────────────────────────────────────

export async function createTask(
  sessionIdOrConfig: string | RunnableConfig,
  name: string,
  description: string,
  metadata?: Record<string, any>,
  cwd?: string,
): Promise<Task> {
  const sessionId = typeof sessionIdOrConfig === "string"
    ? sessionIdOrConfig : sessionIdFromConfig(sessionIdOrConfig);
  const threadId = typeof sessionIdOrConfig === "string"
    ? undefined : threadIdFromConfig(sessionIdOrConfig);
  const resolvedCwd = cwd ?? (await getSessionCwd(sessionId).catch(() => undefined)) ?? process.cwd();

  const id = `task_${crypto.randomUUID()}`;
  const task = TaskSchema.parse({
    id, name, description, status: "pending" as const,
    sessionId, threadId, cwd: resolvedCwd, createdAt: Date.now(), updatedAt: Date.now(),
    metadata: metadata ?? {},
  });
  await saveTask(task);
  // Event-driven: execute immediately, don't wait for polling
  setImmediate(() => executeTask(task.id));
  return task;
}

export async function getTask(id: string): Promise<Task | null> { return findTaskById(id); }

export async function listAllTasks(status?: TaskStatus): Promise<Task[]> {
  const tasks = await listTaskFiles();
  return status ? tasks.filter((t) => t.status === status) : tasks;
}

export async function startTask(id: string): Promise<Task | null> {
  const t = await findTaskById(id);
  if (!t) return null;
  return transitionTask(t.sessionId, id, "start");
}
export async function pauseTask(id: string): Promise<Task | null> {
  const t = await findTaskById(id);
  if (!t) return null;
  return transitionTask(t.sessionId, id, "pause");
}
export async function resumeTask(id: string): Promise<Task | null> {
  const t = await findTaskById(id);
  if (!t) return null;
  return transitionTask(t.sessionId, id, "resume");
}
export async function completeTask(id: string, result?: string): Promise<Task | null> {
  const t = await findTaskById(id);
  if (!t) return null;
  if (result) await saveTask({ ...t, result, updatedAt: Date.now() });
  return transitionTask(t.sessionId, id, "complete");
}

/** Complete a task with usage data captured from the scratch session.
 *  This is called by the task executor before the scratch session is deleted. */
export async function completeTaskWithUsage(
  id: string,
  result: string,
  usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number } | null,
): Promise<Task | null> {
  const t = await findTaskById(id);
  if (!t) return null;
  let cost: number | undefined = undefined;
  if (usage) {
    try {
      const { getSession } = await import("@/services/session/sessions.js");
      const { getEffectiveModelConfig } = await import("@/services/providers/providers.js");
      const session = await getSession(id);
      if (session) {
        const modelCfg = getEffectiveModelConfig(session.config.model);
        const modelCost = modelCfg?.model.cost;
        if (modelCost) {
          const nonCachedInput = Math.max(0, usage.input - (usage.cacheRead ?? 0));
          cost = (nonCachedInput * modelCost.input + usage.output * (modelCost.output ?? 0) + (usage.cacheRead ?? 0) * (modelCost.cacheRead ?? 0) + (usage.cacheWrite ?? 0) * (modelCost.cacheWrite ?? 0)) / 1_000_000;
        }
      }
    } catch {}
  }
  const patch: Partial<Task> = { result, updatedAt: Date.now() };
  if (usage) {
    patch.usage = {
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
      cost,
    };
  }
  await saveTask({ ...t, ...patch });
  return transitionTask(t.sessionId, id, "complete");
}
export async function failTask(id: string, error: string): Promise<Task | null> {
  const t = await findTaskById(id);
  if (!t) return null;
  await saveTask({ ...t, result: error, updatedAt: Date.now() });
  return transitionTask(t.sessionId, id, "fail");
}
export async function cancelTask(id: string): Promise<Task | null> {
  const t = await findTaskById(id);
  if (!t) return null;
  return transitionTask(t.sessionId, id, "cancel");
}

export async function getTaskStats() {
  const all = await listTaskFiles();
  return {
    total: all.length,
    pending: all.filter((t) => t.status === "pending").length,
    running: all.filter((t) => t.status === "running").length,
    completed: all.filter((t) => t.status === "completed").length,
    failed: all.filter((t) => t.status === "failed").length,
    cancelled: all.filter((t) => t.status === "cancelled").length,
    paused: all.filter((t) => t.status === "paused").length,
  };
}

// ─── Executor ───────────────────────────────────────────────────────

let _executor: ((task: Task) => Promise<string>) | null = null;

export function setTaskExecutor(fn: (task: Task) => Promise<string>): void { _executor = fn; }

export async function executeTask(id: string): Promise<Task | null> {
  const task = await findTaskById(id);
  if (!task || task.status !== "pending") return null;
  await startTask(id);
  try {
    if (!_executor) return failTask(id, "no executor registered");
    const result = await _executor(task);
    // The executor now calls completeTaskWithUsage internally, so we just
    // need to fetch the updated task and clean up the scratch session.
    const done = await getTask(id);
    // 仅完成时清理 task 专属执行 session(结果已回写到 task.sessionId)。
    // 失败路径保留 scratch — 用户需要看 crash 现场 / 手动恢复。
    if (done && done.status === "completed") await deleteSession(id);
    return done;
  } catch (e: any) {
    return failTask(id, e.message);
  }
}

// ─── Recovery scan: revert crashed "running" tasks to pending ──────────
// Only `running` is auto-resumed. A pure `pending` task may be one the
// user paused and resumed then never re-ran — leave it alone so the
// user can decide whether to re-trigger.

export async function recoverStaleTasks(): Promise<void> {
  await ensureDir(TASKS_DIR);
  try {
    const all = await listTaskFiles();
    for (const t of all) {
      if (t.status === "running") {
        await saveTask({ ...t, status: "pending", updatedAt: Date.now() });
        setImmediate(() => executeTask(t.id));
      }
    }
  } catch {}
}

// ─── CLI compat ─────────────────────────────────────────────────────

export async function showTask(id: string): Promise<void> {
  const t = await getTask(id);
  console.log(t ? JSON.stringify(t, null, 2) : `Task ${id} not found.`);
}

export async function listTasks(): Promise<void> {
  const tasks = await listAllTasks();
  if (!tasks.length) { console.log("No tasks."); return; }
  const emoji: Record<TaskStatus, string> = {
    pending: "\u25CB", running: "\u25CF", paused: "\u23F8",
    cancelled: "\u23ED", completed: "\u2705", failed: "\u274C",
  };
  for (const t of tasks) console.log(`  ${emoji[t.status]} [${t.id}] ${t.name} — ${t.status}`);
}
