/**
 * Task service — LangGraph-powered lifecycle with MemorySaver checkpointing.
 *
 *   chat → agent → task_create → agent execute → task_complete → chat
 */
import { StateGraph, Annotation, MemorySaver, START, END } from "@langchain/langgraph";
import type { RunnableConfig } from "@langchain/core/runnables";

// ─── State ──────────────────────────────────────────────────────────

export const TaskStatusValues = ["pending", "running", "paused", "completed", "failed", "cancelled"] as const;
export type TaskStatus = (typeof TaskStatusValues)[number];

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

const TaskAnnotation = Annotation.Root({
  id: Annotation<string>,
  name: Annotation<string>,
  description: Annotation<string>,
  status: Annotation<TaskStatus>,
  sessionId: Annotation<string>,
  createdAt: Annotation<number>,
  updatedAt: Annotation<number>,
  completedAt: Annotation<number | undefined>,
  result: Annotation<string | undefined>,
  metadata: Annotation<Record<string, any>>,
  command: Annotation<"start" | "pause" | "resume" | "complete" | "fail" | "cancel">,
});

// ─── Graph ──────────────────────────────────────────────────────────

const checkpointer = new MemorySaver();

const taskGraph = new StateGraph(TaskAnnotation)
  .addNode("start", (s) => {
    if (s.status !== "pending") return {};
    return { status: "running" as const, updatedAt: Date.now() };
  })
  .addNode("pause", (s) => {
    if (s.status !== "running") return {};
    return { status: "paused" as const, updatedAt: Date.now() };
  })
  .addNode("resume", (s) => {
    if (s.status !== "paused") return {};
    return { status: "pending" as const, updatedAt: Date.now() };
  })
  .addNode("complete", (_s) => ({
    status: "completed" as const, completedAt: Date.now(), updatedAt: Date.now(),
  }))
  .addNode("fail", (_s) => ({
    status: "failed" as const, updatedAt: Date.now(),
  }))
  .addNode("cancel", (_s) => ({
    status: "cancelled" as const, updatedAt: Date.now(),
  }))
  .addConditionalEdges(START, (s) => s.command, {
    start: "start", pause: "pause", resume: "resume",
    complete: "complete", fail: "fail", cancel: "cancel",
  })
  .addEdge("start", END)
  .addEdge("pause", END)
  .addEdge("resume", END)
  .addEdge("complete", END)
  .addEdge("fail", END)
  .addEdge("cancel", END)
  .compile({ checkpointer });

// ─── Helpers ────────────────────────────────────────────────────────

const taskIds = new Set<string>();

function cfg(taskId: string): RunnableConfig {
  return { configurable: { thread_id: taskId } };
}

async function read(id: string): Promise<Task | null> {
  const s = await taskGraph.getState(cfg(id));
  return s.values.id ? s.values as unknown as Task : null;
}

// ─── API ────────────────────────────────────────────────────────────

export async function createTask(
  sessionId: string, description: string, metadata?: Record<string, any>,
): Promise<Task> {
  const id = `task_${crypto.randomUUID().slice(0, 8)}`;
  const state = {
    id, name: description.slice(0, 60), description,
    status: "pending" as const, sessionId,
    createdAt: Date.now(), updatedAt: Date.now(),
    metadata: metadata ?? {},
  };
  await taskGraph.invoke(state, cfg(id));
  taskIds.add(id);
  return (await read(id))!;
}

export async function getTask(id: string): Promise<Task | null> {
  return read(id);
}

export async function listAllTasks(status?: TaskStatus): Promise<Task[]> {
  const tasks: Task[] = [];
  for (const id of taskIds) {
    const t = await read(id);
    if (t && (!status || t.status === status)) tasks.push(t);
  }
  return tasks.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getSessionTasks(sessionId: string): Promise<Task[]> {
  const all = await listAllTasks();
  return all.filter((t) => t.sessionId === sessionId);
}

export async function startTask(id: string): Promise<Task | null> {
  const s = await read(id);
  if (!s || s.status !== "pending") return null;
  await taskGraph.invoke({ ...s, command: "start" as const }, cfg(id));
  return read(id);
}

export async function pauseTask(id: string): Promise<Task | null> {
  const s = await read(id);
  if (!s || s.status !== "running") return null;
  await taskGraph.invoke({ ...s, command: "pause" as const }, cfg(id));
  return read(id);
}

export async function resumeTask(id: string): Promise<Task | null> {
  const s = await read(id);
  if (!s || s.status !== "paused") return null;
  await taskGraph.invoke({ ...s, command: "resume" as const }, cfg(id));
  return read(id);
}

export async function completeTask(id: string, result?: string): Promise<Task | null> {
  const s = await read(id);
  if (!s) return null;
  await taskGraph.invoke({ ...s, command: "complete" as const, result: result || s.result }, cfg(id));
  return read(id);
}

export async function failTask(id: string, error: string): Promise<Task | null> {
  const s = await read(id);
  if (!s) return null;
  await taskGraph.invoke({ ...s, command: "fail" as const, result: error }, cfg(id));
  return read(id);
}

export async function cancelTask(id: string): Promise<Task | null> {
  const s = await read(id);
  if (!s) return null;
  await taskGraph.invoke({ ...s, command: "cancel" as const }, cfg(id));
  return read(id);
}

export async function deleteTask(id: string): Promise<boolean> {
  taskIds.delete(id);
  return true;
}

export async function getTaskStats() {
  const all = await listAllTasks();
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

// Task executor — now integrated into the agent's ReAct loop via tools
let _executor: ((task: Task) => Promise<string>) | null = null;

export function setTaskExecutor(fn: (task: Task) => Promise<string>): void {
  _executor = fn;
}

export async function executeTask(id: string): Promise<Task | null> {
  const task = await read(id);
  if (!task || task.status !== "pending") return null;
  await startTask(id);
  try {
    const result = _executor ? await _executor(task) : "No executor registered";
    return completeTask(id, result);
  } catch (e: any) {
    return failTask(id, e.message);
  }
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
