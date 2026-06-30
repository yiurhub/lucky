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
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import { z } from "zod";
import type { RunnableConfig } from "@langchain/core/runnables";
import { getLuckyDir } from "@/config/index.js";
import { deleteSession } from "@/services/sessions.js";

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
  createdAt: z.number(),
  updatedAt: z.number(),
  completedAt: z.number().optional(),
  result: z.string().optional(),
  metadata: z.record(z.any()),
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

function ensureDir(dir: string): void { if (!existsSync(dir)) mkdirSync(dir, { recursive: true }); }

function saveTask(task: Task): void {
  ensureDir(sessionDir(task.sessionId));
  writeFileSync(taskFilePath(task.sessionId, task.id), JSON.stringify(task, null, 2));
}

function loadTask(sid: string, id: string): Task | null {
  try { return TaskSchema.parse(JSON.parse(readFileSync(taskFilePath(sid, id), "utf-8"))); } catch { return null; }
}

function listTaskFiles(sessionId?: string): Task[] {
  ensureDir(TASKS_DIR);
  if (sessionId) {
    const dir = sessionDir(sessionId);
    if (!existsSync(dir)) return [];
    try {
      return readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => { try { return TaskSchema.parse(JSON.parse(readFileSync(join(dir, f), "utf-8"))); } catch { return null; } })
        .filter(Boolean) as Task[];
    } catch { return []; }
  }
  const all: Task[] = [];
  try {
    for (const d of readdirSync(TASKS_DIR, { withFileTypes: true }).filter((x) => x.isDirectory())) {
      const dp = join(TASKS_DIR, d.name);
      for (const f of readdirSync(dp).filter((x) => x.endsWith(".json"))) {
        try { all.push(TaskSchema.parse(JSON.parse(readFileSync(join(dp, f), "utf-8")))); } catch {}
      }
    }
  } catch {}
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

function findTaskById(id: string): Task | null {
  ensureDir(TASKS_DIR);
  try {
    for (const d of readdirSync(TASKS_DIR, { withFileTypes: true }).filter((x) => x.isDirectory())) {
      const p = taskFilePath(d.name, id);
      if (existsSync(p)) { try { return TaskSchema.parse(JSON.parse(readFileSync(p, "utf-8"))); } catch { return null; } }
    }
  } catch {}
  return null;
}

// ─── Transition ─────────────────────────────────────────────────────

function transitionTask(sid: string, id: string, cmd: Command): Task | null {
  const task = loadTask(sid, id);
  if (!task) return null;
  if (!transitions[task.status]?.[cmd]) return null;
  const next = applyTransition(task, cmd);
  saveTask(next);
  return next;
}

// ─── Public API ─────────────────────────────────────────────────────

export async function createTask(
  sessionIdOrConfig: string | RunnableConfig,
  name: string,
  description: string,
  metadata?: Record<string, any>,
): Promise<Task> {
  const sessionId = typeof sessionIdOrConfig === "string"
    ? sessionIdOrConfig : sessionIdFromConfig(sessionIdOrConfig);
  const threadId = typeof sessionIdOrConfig === "string"
    ? undefined : threadIdFromConfig(sessionIdOrConfig);

  const id = `task_${crypto.randomUUID()}`;
  const task = TaskSchema.parse({
    id, name, description, status: "pending" as const,
    sessionId, threadId, createdAt: Date.now(), updatedAt: Date.now(),
    metadata: metadata ?? {},
  });
  saveTask(task);
  // Event-driven: execute immediately, don't wait for polling
  setImmediate(() => executeTask(task.id));
  return task;
}

export async function getTask(id: string): Promise<Task | null> { return findTaskById(id); }

export async function listAllTasks(status?: TaskStatus): Promise<Task[]> {
  const tasks = listTaskFiles();
  return status ? tasks.filter((t) => t.status === status) : tasks;
}

export async function startTask(id: string): Promise<Task | null> {
  const t = findTaskById(id);
  if (!t) return null;
  return transitionTask(t.sessionId, id, "start");
}
export async function pauseTask(id: string): Promise<Task | null> {
  const t = findTaskById(id);
  if (!t) return null;
  return transitionTask(t.sessionId, id, "pause");
}
export async function resumeTask(id: string): Promise<Task | null> {
  const t = findTaskById(id);
  if (!t) return null;
  return transitionTask(t.sessionId, id, "resume");
}
export async function completeTask(id: string, result?: string): Promise<Task | null> {
  const t = findTaskById(id);
  if (!t) return null;
  if (result) saveTask({ ...t, result, updatedAt: Date.now() });
  return transitionTask(t.sessionId, id, "complete");
}
export async function failTask(id: string, error: string): Promise<Task | null> {
  const t = findTaskById(id);
  if (!t) return null;
  saveTask({ ...t, result: error, updatedAt: Date.now() });
  return transitionTask(t.sessionId, id, "fail");
}
export async function cancelTask(id: string): Promise<Task | null> {
  const t = findTaskById(id);
  if (!t) return null;
  return transitionTask(t.sessionId, id, "cancel");
}

export async function getTaskStats() {
  const all = listTaskFiles();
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
  const task = findTaskById(id);
  if (!task || task.status !== "pending") return null;
  await startTask(id);
  try {
    const result = _executor ? await _executor(task) : "No executor registered";
    const done = await completeTask(id, result);
    if (done) deleteSession(id); // 仅完成时清理 task 专属执行 session(结果已回写到 task.sessionId)
    return done;
  } catch (e: any) {
    return failTask(id, e.message);
  }
}

// ─── Recovery scan: reset stuck "running" tasks on startup ──────────

export function recoverStaleTasks(): void {
  ensureDir(TASKS_DIR);
  try {
    const all = listTaskFiles();
    for (const t of all) {
      if (t.status === "running") {
        // Task was running when process crashed — revert to pending
        saveTask({ ...t, status: "pending", updatedAt: Date.now() });
        setImmediate(() => executeTask(t.id));
      }
      if (t.status === "pending") {
        // Any pending tasks from before restart — execute them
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
