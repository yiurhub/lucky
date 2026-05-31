/**
 * Task service — file-based JSON persistence with data-driven state machine,
 * deeply integrated with LangChain sessions.
 *
 *   chat → agent → task_create → agent execute → task_complete → chat:
 *   1. User asks agent to do something; agent creates a task via |createTask|.
 *   2. Agent's ReAct loop invokes |task_execute| tool to run pending tasks.
 *   3. Results flow back through the agent into the session conversation.
 *
 *   Tasks live inside the session directory:
 *     ~/.lucky/sessions/{sessionId}/tasks/{taskId}.json
 *   This ensures tasks are deleted alongside sessions — no orphaned files.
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

// ─── State ──────────────────────────────────────────────────────────

export const TaskStatusValues = ["pending", "running", "paused", "completed", "failed", "cancelled"] as const;
export type TaskStatus = (typeof TaskStatusValues)[number];

export const TaskSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  status: z.enum(TaskStatusValues),
  sessionId: z.string(),
  /** LangChain thread_id from the RunnableConfig that created this task */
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

// ─── LangChain session integration ──────────────────────────────────

/** Extract sessionId from a LangChain RunnableConfig, falling back to "main". */
function sessionIdFromConfig(config?: RunnableConfig): string {
  return (config?.configurable?.sessionId as string) || "main";
}

/** Extract threadId from a LangChain RunnableConfig, if set. */
function threadIdFromConfig(config?: RunnableConfig): string | undefined {
  return config?.configurable?.thread_id as string | undefined;
}

// ─── File persistence (inside session dirs) ─────────────────────────

const SESSIONS_DIR = join(getLuckyDir(), "sessions");

function tasksDir(sessionId: string): string {
  return join(SESSIONS_DIR, sessionId, "tasks");
}

function taskPath(sessionId: string, taskId: string): string {
  return join(tasksDir(sessionId), `${taskId}.json`);
}

function ensureDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function saveTask(task: Task): void {
  ensureDir(tasksDir(task.sessionId));
  writeFileSync(taskPath(task.sessionId, task.id), JSON.stringify(task, null, 2));
}

function loadTask(sessionId: string, id: string): Task | null {
  try {
    const raw = readFileSync(taskPath(sessionId, id), "utf-8");
    return TaskSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function listTaskFiles(sessionId?: string): Task[] {
  ensureDir(SESSIONS_DIR);
  if (sessionId) {
    const dir = tasksDir(sessionId);
    if (!existsSync(dir)) return [];
    try {
      return readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => {
          try {
            return TaskSchema.parse(JSON.parse(readFileSync(join(dir, f), "utf-8")));
          } catch { return null; }
        })
        .filter(Boolean) as Task[];
    } catch { return []; }
  }

  // Cross-session listing — iterate all session dirs for their tasks/ subdirs
  const all: Task[] = [];
  try {
    const dirs = readdirSync(SESSIONS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory());
    for (const d of dirs) {
      const td = tasksDir(d.name);
      if (!existsSync(td)) continue;
      try {
        for (const f of readdirSync(td).filter((x) => x.endsWith(".json"))) {
          try {
            all.push(TaskSchema.parse(JSON.parse(readFileSync(join(td, f), "utf-8"))));
          } catch { /* skip corrupt */ }
        }
      } catch { /* skip unreadable */ }
    }
  } catch { /* no sessions yet */ }
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

function findTaskById(id: string): Task | null {
  ensureDir(SESSIONS_DIR);
  try {
    for (const d of readdirSync(SESSIONS_DIR, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const p = taskPath(d.name, id);
      if (existsSync(p)) {
        try { return TaskSchema.parse(JSON.parse(readFileSync(p, "utf-8"))); } catch { return null; }
      }
    }
  } catch { /* no sessions yet */ }
  return null;
}

// ─── Transition + persist ───────────────────────────────────────────

function transitionTask(sessionId: string, id: string, cmd: Command): Task | null {
  const task = loadTask(sessionId, id);
  if (!task) return null;
  if (!transitions[task.status]?.[cmd]) return null;
  const next = applyTransition(task, cmd);
  saveTask(next);
  return next;
}

// ─── Public API — accepts both string and RunnableConfig ────────────

/**
 * Create a task.
 *
 * Accepts a sessionId string (CLI compat) or a LangChain RunnableConfig
 * directly from agent tool calls. The canonical LangChain path:
 *
 *   createTask(config, "name", "optional detailed description")
 *
 * extracts sessionId + threadId from config.configurable.
 */
export async function createTask(
  sessionIdOrConfig: string | RunnableConfig,
  name: string,
  description: string,
  metadata?: Record<string, any>,
): Promise<Task> {
  const sessionId = typeof sessionIdOrConfig === "string"
    ? sessionIdOrConfig
    : sessionIdFromConfig(sessionIdOrConfig);
  const threadId = typeof sessionIdOrConfig === "string"
    ? undefined
    : threadIdFromConfig(sessionIdOrConfig);

  const id = `task_${crypto.randomUUID()}`;
  const task = TaskSchema.parse({
    id,
    name,
    description,
    status: "pending" as const,
    sessionId,
    threadId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    metadata: metadata ?? {},
  });
  saveTask(task);
  return task;
}

export async function getTask(id: string): Promise<Task | null> {
  return findTaskById(id);
}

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
  if (result) {
    saveTask({ ...t, result, updatedAt: Date.now() });
  }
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

export function setTaskExecutor(fn: (task: Task) => Promise<string>): void {
  _executor = fn;
}

export async function executeTask(id: string): Promise<Task | null> {
  const task = findTaskById(id);
  if (!task || task.status !== "pending") return null;
  await startTask(id);
  try {
    const result = _executor ? await _executor(task) : "No executor registered";
    return completeTask(id, result);
  } catch (e: any) {
    return failTask(id, e.message);
  }
}

// ─── Scheduler ─────────────────────────────────────────────────────

let _scheduler: ReturnType<typeof setInterval> | null = null;

/** Start polling for pending tasks and executing them. */
export function startTaskScheduler(intervalMs = 5000): void {
  if (_scheduler) return;
  _scheduler = setInterval(() => {
    if (!_executor) return;
    const pending = listTaskFiles().filter((t) => t.status === "pending");
    for (const task of pending) {
      executeTask(task.id).catch(() => {});
    }
  }, intervalMs);
}

export function stopTaskScheduler(): void {
  if (_scheduler) { clearInterval(_scheduler); _scheduler = null; }
}

// ─── Process exit cleanup ─────────────────────────────────────────

function cleanup() {
  stopTaskScheduler();
}
process.on("beforeExit", cleanup);
process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
process.on("SIGHUP", cleanup);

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
