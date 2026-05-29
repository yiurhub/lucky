/**
 * Task service — agent-driven task queue integrated with LangGraph execution.
 *
 *   chat → agent → task_create → agent execute → task_complete → chat:
 *   1. User asks agent to do something; agent creates a task via |createTask|.
 *   2. Agent's ReAct loop invokes |task_execute| tool to run pending tasks.
 *   3. Results flow back through the agent into the session conversation.
 *
 *   Uses the LangGraph agent as the execution framework — no custom scheduler.
 */
import { getLuckyDir } from "@/config/index.js";
import { join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from "fs";
import crypto from "crypto";

const TASK_DIR = join(getLuckyDir(), "tasks");

export type TaskStatus = "pending" | "running" | "paused" | "completed" | "failed" | "cancelled";

export interface Task {
  id: string;
  name: string;
  description: string;
  status: TaskStatus;
  sessionId: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  result?: string;
  metadata: Record<string, any>;
}

const store = new Map<string, Task>();

// Agent-triggered callback — set by initAgent
type TaskExecutor = (task: Task) => Promise<string>;
let taskExecutor: TaskExecutor | null = null;

/** Register the agent-invoke callback for task execution. */
export function setTaskExecutor(fn: TaskExecutor): void {
  taskExecutor = fn;
}

function ensureDir() {
  if (!existsSync(TASK_DIR)) mkdirSync(TASK_DIR, { recursive: true });
}

function save(task: Task) {
  ensureDir();
  writeFileSync(join(TASK_DIR, `${task.id}.json`), JSON.stringify(task, null, 2));
}

function loadAll() {
  ensureDir();
  for (const f of readdirSync(TASK_DIR).filter(f => f.endsWith(".json"))) {
    try { const t: Task = JSON.parse(readFileSync(join(TASK_DIR, f), "utf-8")); store.set(t.id, t); } catch {}
  }
}
loadAll();

export function createTask(sessionId: string, description: string, metadata?: Record<string, any>): Task {
  const task: Task = {
    id: `task_${crypto.randomUUID().slice(0, 8)}`,
    name: description.slice(0, 60),
    description,
    status: "pending",
    sessionId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    metadata: metadata || {},
  };
  store.set(task.id, task);
  save(task);
  return task;
}

export function getTask(id: string): Task | undefined { return store.get(id); }

export function listAllTasks(status?: TaskStatus): Task[] {
  const all = [...store.values()];
  return status ? all.filter(t => t.status === status) : all.sort((a, b) => b.createdAt - a.createdAt);
}

export function getSessionTasks(sessionId: string): Task[] {
  return listAllTasks().filter(t => t.sessionId === sessionId);
}

function patch(id: string, update: Partial<Task>): Task | null {
  const t = store.get(id);
  if (!t) return null;
  Object.assign(t, update, { updatedAt: Date.now() });
  save(t);
  return t;
}

/** Execute a task through the registered agent callback. */
export async function executeTask(id: string): Promise<Task | null> {
  const task = store.get(id);
  if (!task || task.status !== "pending") return null;
  patch(id, { status: "running" });
  try {
    const result = taskExecutor ? await taskExecutor(task) : "No executor registered";
    return patch(id, { status: "completed", completedAt: Date.now(), result });
  } catch (e: any) {
    return patch(id, { status: "failed", result: e.message });
  }
}

export function cancelTask(id: string): Task | null {
  return patch(id, { status: "cancelled" });
}

export function deleteTask(id: string): boolean {
  if (!store.delete(id)) return false;
  try { unlinkSync(join(TASK_DIR, `${id}.json`)); } catch {}
  return true;
}

export function getTaskStats() {
  const all = listAllTasks();
  return {
    total: all.length,
    pending: all.filter(t => t.status === "pending").length,
    running: all.filter(t => t.status === "running").length,
    completed: all.filter(t => t.status === "completed").length,
    failed: all.filter(t => t.status === "failed").length,
    cancelled: all.filter(t => t.status === "cancelled").length,
    paused: all.filter(t => t.status === "paused").length,
  };
}

export function pauseTask(id: string): Task | null {
  return patch(id, { status: "paused" as TaskStatus });
}

export function resumeTask(id: string): Task | null {
  const t = store.get(id);
  if (!t || t.status !== "paused") return null;
  return patch(id, { status: "pending" });
}

export function startTask(id: string): Task | null {
  const t = store.get(id);
  if (!t || t.status !== "pending") return null;
  return patch(id, { status: "running" });
}

export function completeTask(id: string, result?: string): Task | null {
  return patch(id, { status: "completed", completedAt: Date.now(), result });
}

export function failTask(id: string, error: string): Task | null {
  return patch(id, { status: "failed", result: error });
}

export async function showTask(id: string): Promise<void> {
  const t = getTask(id);
  if (!t) { console.log(`Task ${id} not found.`); return; }
  console.log(JSON.stringify(t, null, 2));
}

// CLI-friendly output
export async function listTasks(): Promise<void> {
  const tasks = listAllTasks();
  if (!tasks.length) { console.log("No tasks."); return; }
  const emoji: Record<TaskStatus, string> = {
    pending: "\u25CB", running: "\u25CF", paused: "\u23F8",
    cancelled: "\u23ED", completed: "\u2705", failed: "\u274C",
  };
  for (const t of tasks) console.log(`  ${emoji[t.status]} [${t.id}] ${t.name} — ${t.status}`);
}
