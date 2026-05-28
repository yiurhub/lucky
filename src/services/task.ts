/**
 * Task management service - Agent-driven task queue with pause/resume/cancel
 */
import { getLuckyDir } from "../config/index.js";
import { join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import crypto from "crypto";

const TASK_DIR = join(getLuckyDir(), "tasks");

export type TaskStatus = "pending" | "running" | "paused" | "completed" | "failed" | "cancelled";

export interface Task {
  id: string;
  name: string;
  description: string;
  status: TaskStatus;
  mode: "chat" | "task";
  sessionId?: string;
  sandboxId?: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  result?: string;
  toolCalls: Array<{ tool: string; args: Record<string, any>; result?: any; timestamp: number }>;
  metadata: Record<string, any>;
}

const taskStore = new Map<string, Task>();

function ensureTaskDir(): void {
  if (!existsSync(TASK_DIR)) {
    mkdirSync(TASK_DIR, { recursive: true });
  }
}

function saveTask(task: Task): void {
  ensureTaskDir();
  writeFileSync(join(TASK_DIR, `${task.id}.json`), JSON.stringify(task, null, 2));
}

function loadTasks(): void {
  ensureTaskDir();
  const files = readdirSync(TASK_DIR).filter(f => f.endsWith(".json"));
  for (const file of files) {
    try {
      const task: Task = JSON.parse(readFileSync(join(TASK_DIR, file), "utf-8"));
      taskStore.set(task.id, task);
    } catch { /* skip corrupted */ }
  }
}

// Load on startup
loadTasks();

/**
 * Create a new task
 */
export function createTask(description: string, mode: "chat" | "task" = "task", sessionId?: string): Task {
  const id = `task_${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();

  const task: Task = {
    id,
    name: description.slice(0, 60),
    description,
    status: "pending",
    mode,
    sessionId,
    createdAt: now,
    updatedAt: now,
    toolCalls: [],
    metadata: {},
  };

  taskStore.set(id, task);
  saveTask(task);
  return task;
}

/**
 * Get task by ID
 */
export function getTask(id: string): Task | undefined {
  return taskStore.get(id);
}

/**
 * List all tasks
 */
export function listAllTasks(status?: TaskStatus): Task[] {
  const all = Array.from(taskStore.values());
  if (status) return all.filter(t => t.status === status);
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Start a task (pending → running)
 */
export function startTask(id: string, sandboxId?: string): Task | null {
  const task = taskStore.get(id);
  if (!task || task.status !== "pending") return null;

  task.status = "running";
  task.updatedAt = Date.now();
  if (sandboxId) task.sandboxId = sandboxId;
  saveTask(task);
  return task;
}

/**
 * Pause a running task
 */
export function pauseTask(id: string): Task | null {
  const task = taskStore.get(id);
  if (!task || task.status !== "running") return null;

  task.status = "paused";
  task.updatedAt = Date.now();
  saveTask(task);
  return task;
}

/**
 * Resume a paused task
 */
export function resumeTask(id: string): Task | null {
  const task = taskStore.get(id);
  if (!task || task.status !== "paused") return null;

  task.status = "running";
  task.updatedAt = Date.now();
  saveTask(task);
  return task;
}

/**
 * Complete a task
 */
export function completeTask(id: string, result?: string): Task | null {
  const task = taskStore.get(id);
  if (!task) return null;

  task.status = "completed";
  task.completedAt = Date.now();
  task.updatedAt = Date.now();
  if (result) task.result = result;
  saveTask(task);
  return task;
}

/**
 * Fail a task
 */
export function failTask(id: string, error: string): Task | null {
  const task = taskStore.get(id);
  if (!task) return null;

  task.status = "failed";
  task.result = error;
  task.updatedAt = Date.now();
  saveTask(task);
  return task;
}

/**
 * Cancel a task
 */
export function cancelTask(id: string): Task | null {
  const task = taskStore.get(id);
  if (!task) return null;

  task.status = "cancelled";
  task.updatedAt = Date.now();
  saveTask(task);
  return task;
}

/**
 * Record a tool call for a task
 */
export function recordToolCall(
  taskId: string,
  tool: string,
  args: Record<string, any>,
  result?: any
): void {
  const task = taskStore.get(taskId);
  if (!task) return;

  task.toolCalls.push({ tool, args, result, timestamp: Date.now() });
  task.updatedAt = Date.now();
  saveTask(task);
}

/**
 * Delete a task
 */
export function deleteTask(id: string): boolean {
  const task = taskStore.get(id);
  if (!task) return false;

  taskStore.delete(id);
  try {
    const { unlinkSync } = require("fs");
    unlinkSync(join(TASK_DIR, `${id}.json`));
  } catch { /* ignore */ }
  return true;
}

/**
 * Get task statistics
 */
export function getTaskStats(): {
  total: number;
  pending: number;
  running: number;
  paused: number;
  completed: number;
  failed: number;
  cancelled: number;
} {
  const all = listAllTasks();
  return {
    total: all.length,
    pending: all.filter(t => t.status === "pending").length,
    running: all.filter(t => t.status === "running").length,
    paused: all.filter(t => t.status === "paused").length,
    completed: all.filter(t => t.status === "completed").length,
    failed: all.filter(t => t.status === "failed").length,
    cancelled: all.filter(t => t.status === "cancelled").length,
  };
}

/**
 * Get tasks for a session
 */
export function getSessionTasks(sessionId: string): Task[] {
  return listAllTasks().filter(t => t.sessionId === sessionId);
}

// CLI-friendly output function (for `lucky task list`)
export async function listTasks(): Promise<void> {
  const tasks = listAllTasks();
  if (tasks.length === 0) {
    console.log("No tasks found.");
    return;
  }

  const statusEmoji: Record<TaskStatus, string> = {
    pending: "\u25CB",
    running: "\u25CF",
    paused: "\u23F8",
    completed: "\u2705",
    failed: "\u274C",
    cancelled: "\u23ED",
  };

  console.log("Tasks:");
  for (const t of tasks) {
    console.log(`  ${statusEmoji[t.status]} [${t.id}] ${t.name}`);
    console.log(`    Status: ${t.status} | Mode: ${t.mode} | Created: ${new Date(t.createdAt).toISOString()}`);
    if (t.result) console.log(`    Result: ${t.result.slice(0, 100)}`);
    if (t.toolCalls.length > 0) {
      console.log(`    Tools: ${t.toolCalls.map(tc => tc.tool).join(", ")}`);
    }
  }
}

export async function showTask(id: string): Promise<void> {
  const t = getTask(id);
  if (!t) {
    console.log(`Task ${id} not found.`);
    return;
  }
  console.log(JSON.stringify(t, null, 2));
}
