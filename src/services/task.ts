/**
 * Task service — LangGraph-powered task lifecycle with InMemoryStore session scoping.
 *
 *   chat → agent → task_create → agent execute → task_complete → chat:
 *   1. User asks agent to do something; agent creates a task via |createTask|.
 *   2. Agent's ReAct loop invokes |task_execute| tool to run pending tasks.
 *   3. Results flow back through the agent into the session conversation.
 *
 *   Uses LangGraph StateGraph for lifecycle + InMemoryStore for session isolation.
 */
import { StateGraph, Annotation, MemorySaver, START, END, InMemoryStore } from "@langchain/langgraph";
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
  command: Annotation<"start" | "pause" | "resume" | "complete" | "fail" | "cancel" | "init">,
});

// ─── Transition table (data-driven, not hardcoded) ──────────────────

type Command = "start" | "pause" | "resume" | "complete" | "fail" | "cancel";

const transitions: Record<TaskStatus, Partial<Record<Command, TaskStatus>>> = {
  pending: { start: "running", cancel: "cancelled" },
  running: { pause: "paused", complete: "completed", fail: "failed", cancel: "cancelled" },
  paused:  { resume: "pending", cancel: "cancelled" },
  completed: {},
  failed: {},
  cancelled: {},
};

function transition(state: Task, cmd: Command): Partial<Task> {
  const next = transitions[state.status]?.[cmd];
  if (!next) return {};
  const patch: Partial<Task> = { status: next, updatedAt: Date.now() };
  if (next === "completed") patch.completedAt = Date.now();
  return patch;
}

// ─── Graph ──────────────────────────────────────────────────────────

const checkpointer = new MemorySaver();

const nodeFns = {
  start:     (s: Task) => transition(s, "start"),
  pause:     (s: Task) => transition(s, "pause"),
  resume:    (s: Task) => transition(s, "resume"),
  complete:  (s: Task) => transition(s, "complete"),
  fail:      (s: Task) => transition(s, "fail"),
  cancel:    (s: Task) => transition(s, "cancel"),
};

const taskGraph = new StateGraph(TaskAnnotation)
  .addNode("start", nodeFns.start)
  .addNode("pause", nodeFns.pause)
  .addNode("resume", nodeFns.resume)
  .addNode("complete", nodeFns.complete)
  .addNode("fail", nodeFns.fail)
  .addNode("cancel", nodeFns.cancel)
  .addConditionalEdges(START, (s) => s.command, {
    start: "start", pause: "pause", resume: "resume",
    complete: "complete", fail: "fail", cancel: "cancel",
    init: END,
  })
  .addEdge("start", END)
  .addEdge("pause", END)
  .addEdge("resume", END)
  .addEdge("complete", END)
  .addEdge("fail", END)
  .addEdge("cancel", END)
  .compile({ checkpointer });

// ─── Store (session-scoped) ─────────────────────────────────────────

const store = new InMemoryStore();

function ns(sessionId: string): string[] { return ["sessions", sessionId]; }

async function save(task: Task) {
  await store.put(ns(task.sessionId), task.id, task);
}

async function load(sessionId: string, id: string): Promise<Task | null> {
  const item = await store.get(ns(sessionId), id);
  return item?.value as Task ?? null;
}

async function list(sessionId?: string): Promise<Task[]> {
  const items = await store.search(sessionId ? ns(sessionId) : ["sessions"], { limit: 1000 });
  return items.map(i => i.value as Task).sort((a, b) => b.createdAt - a.createdAt);
}

async function remove(task: Task) {
  await store.delete(ns(task.sessionId), task.id);
}

// ─── Helpers ────────────────────────────────────────────────────────

function threadConfig(taskId: string): RunnableConfig {
  return { configurable: { thread_id: taskId } };
}

async function readFromGraph(id: string): Promise<Task | null> {
  const s = await taskGraph.getState(threadConfig(id));
  return s.values.id ? s.values as unknown as Task : null;
}

async function runCommand(sessionId: string, id: string, cmd: Command): Promise<Task | null> {
  const t = await load(sessionId, id);
  if (!t) return null;
  if (!transitions[t.status]?.[cmd]) return null;
  await taskGraph.invoke({ ...t, command: cmd }, threadConfig(id));
  const next = await readFromGraph(id);
  if (next) await save(next);
  return next;
}

// ─── API ────────────────────────────────────────────────────────────

export async function createTask(
  sessionId: string,
  description: string,
  metadata?: Record<string, any>,
): Promise<Task> {
  const id = `task_${crypto.randomUUID()}`;
  const task: Task = {
    id, name: description.slice(0, 60), description,
    status: "pending", sessionId,
    createdAt: Date.now(), updatedAt: Date.now(),
    metadata: metadata ?? {},
  };
  await taskGraph.invoke({ ...task, command: "init" as const }, threadConfig(id));
  await save(task);
  return task;
}

export async function getTask(id: string): Promise<Task | null> {
  return readFromGraph(id) ?? null;
}

export async function getTaskBySession(sessionId: string, id: string): Promise<Task | null> {
  return load(sessionId, id);
}

export async function listAllTasks(status?: TaskStatus): Promise<Task[]> {
  const tasks = await list();
  return status ? tasks.filter(t => t.status === status) : tasks;
}

export async function listSessionTasks(sessionId: string): Promise<Task[]> {
  return list(sessionId);
}

export async function startTask(id: string): Promise<Task | null> {
  const t = await readFromGraph(id);
  if (!t) return null;
  return runCommand(t.sessionId, id, "start");
}

export async function pauseTask(id: string): Promise<Task | null> {
  const t = await readFromGraph(id);
  if (!t) return null;
  return runCommand(t.sessionId, id, "pause");
}

export async function resumeTask(id: string): Promise<Task | null> {
  const t = await readFromGraph(id);
  if (!t) return null;
  return runCommand(t.sessionId, id, "resume");
}

export async function completeTask(id: string, result?: string): Promise<Task | null> {
  const t = await readFromGraph(id);
  if (!t) return null;
  // Update result before transition
  if (result) {
    await taskGraph.invoke({ ...t, result, command: "init" as const }, threadConfig(id));
  }
  return runCommand(t.sessionId, id, "complete");
}

export async function failTask(id: string, error: string): Promise<Task | null> {
  const t = await readFromGraph(id);
  if (!t) return null;
  await taskGraph.invoke({ ...t, result: error, command: "init" as const }, threadConfig(id));
  return runCommand(t.sessionId, id, "fail");
}

export async function cancelTask(id: string): Promise<Task | null> {
  const t = await readFromGraph(id);
  if (!t) return null;
  return runCommand(t.sessionId, id, "cancel");
}

export async function deleteTask(id: string): Promise<boolean> {
  const t = await readFromGraph(id);
  if (!t) return false;
  await remove(t);
  return true;
}

export async function getTaskStats() {
  const all = await list();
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
  const task = await readFromGraph(id);
  if (!task || task.status !== "pending") return null;
  await startTask(id);
  try {
    const result = _executor ? await _executor(task) : "No executor registered";
    return completeTask(id, result);
  } catch (e: any) {
    return failTask(id, e.message);
  }
}

// ─── Legacy compat ──────────────────────────────────────────────────

/** @deprecated use listSessionTasks */
export const getSessionTasks = listSessionTasks;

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
