/**
 * Task service — CC-parity structured todo list. Tasks are tracking
 * entries, NOT background execution units: TaskCreate / TaskUpdate /
 * TaskList just create/update/read items. Nothing runs automatically
 * (the old executor + scratch-session machinery is gone); the agent
 * decides in a later turn whether/how to act on a task.
 *
 * Persisted at ~/.lucky/tasks/{sessionId}/{taskId}.json
 */
import { join } from 'path';
import { mkdir, readFile, writeFile, readdir, access, unlink } from 'fs/promises';
import { z } from 'zod';
import { getLuckyDir } from '@/config/index.js';

// ─── State ──────────────────────────────────────────────────────────

export const TaskStatusValues = ['pending', 'in_progress', 'completed'] as const;
export type TaskStatus = (typeof TaskStatusValues)[number];

export const TaskSchema = z.object({
  id: z.string(),
  subject: z.string(),
  description: z.string(),
  activeForm: z.string().optional(),
  status: z.enum(TaskStatusValues),
  sessionId: z.string(),
  owner: z.string().optional(),
  blocks: z.array(z.string()),
  blockedBy: z.array(z.string()),
  metadata: z.record(z.any()).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type Task = z.infer<typeof TaskSchema>;

// ─── File persistence: ~/.lucky/tasks/{sessionId}/{taskId}.json ─────

const TASKS_DIR = join(getLuckyDir(), 'tasks');

function sessionDir(sid: string): string {
  return join(TASKS_DIR, sid);
}

function taskFilePath(sid: string, tid: string): string {
  return join(sessionDir(sid), `${tid}.json`);
}

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

// In-memory index keyed by task id. Built once at startup (or first lookup)
// and kept current by write-through on every save. The on-disk JSON stays
// the source of truth — the index is rebuildable from disk.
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
        const files = (await readdir(dp)).filter((x) => x.endsWith('.json'));
        for (const f of files) {
          try {
            const text = await readFile(join(dp, f), 'utf-8');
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
  indexBuildPromise = rebuildTaskIndex().then(() => {
    indexBuilt = true;
  });
  return indexBuildPromise;
}

async function saveTask(task: Task): Promise<void> {
  await ensureDir(sessionDir(task.sessionId));
  await writeFile(taskFilePath(task.sessionId, task.id), JSON.stringify(task, null, 2));
  await ensureIndex();
  taskIndex.set(task.id, task);
}

async function findTaskById(id: string): Promise<Task | null> {
  await ensureIndex();
  return taskIndex.get(id) ?? null;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

// ─── Public API (CC TaskCreateTool / TaskUpdateTool / TaskListTool parity) ──

/** Create a task. Returns the created entry. Nothing executes automatically. */
export async function createTask(
  sessionId: string,
  subject: string,
  description: string,
  metadata?: Record<string, any>
): Promise<Task> {
  const id = `task_${crypto.randomUUID()}`;
  const task = TaskSchema.parse({
    id,
    subject,
    description,
    status: 'pending' as const,
    sessionId,
    blocks: [],
    blockedBy: [],
    metadata: metadata ?? {},
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  await saveTask(task);
  return task;
}

export async function getTask(id: string): Promise<Task | null> {
  return findTaskById(id);
}

/** List tasks, newest first. Filter by session / status when given. */
export async function listAllTasks(sessionId?: string, status?: TaskStatus): Promise<Task[]> {
  await ensureIndex();
  let all = [...taskIndex.values()];
  if (sessionId) all = all.filter((t) => t.sessionId === sessionId);
  if (status) all = all.filter((t) => t.status === status);
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

/** Update task fields (CC TaskUpdateTool). A `null` metadata key deletes it. */
export async function updateTask(
  id: string,
  patch: Partial<Pick<Task, 'subject' | 'description' | 'activeForm' | 'status' | 'owner'>> & {
    addBlocks?: string[];
    addBlockedBy?: string[];
    metadata?: Record<string, unknown>;
  }
): Promise<Task | null> {
  const t = await findTaskById(id);
  if (!t) return null;
  const next: Task = { ...t };
  if (patch.subject !== undefined) next.subject = patch.subject;
  if (patch.description !== undefined) next.description = patch.description;
  if (patch.activeForm !== undefined) next.activeForm = patch.activeForm;
  if (patch.status !== undefined) next.status = patch.status;
  if (patch.owner !== undefined) next.owner = patch.owner;
  if (patch.metadata) {
    const merged = { ...(next.metadata ?? {}) };
    for (const [k, v] of Object.entries(patch.metadata)) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    next.metadata = merged;
  }
  for (const b of patch.addBlocks ?? []) if (!next.blocks.includes(b)) next.blocks.push(b);
  for (const b of patch.addBlockedBy ?? []) if (!next.blockedBy.includes(b)) next.blockedBy.push(b);
  next.updatedAt = Date.now();
  await saveTask(next);
  // CC `blockTask(from,to)` parity (utils/tasks.ts:458-486): the edge is
  // written on BOTH sides atomically — this task's blocks push the other
  // task's blockedBy, and vice versa. A one-sided write leaves the task
  // graph inconsistent for TaskList / blocked-by lookups.
  if (patch.addBlocks?.length) {
    for (const b of patch.addBlocks) {
      const other = await findTaskById(b);
      if (!other || other.id === id || other.blockedBy.includes(id)) continue;
      other.blockedBy = [...other.blockedBy, id];
      other.updatedAt = Date.now();
      await saveTask(other);
    }
  }
  if (patch.addBlockedBy?.length) {
    for (const b of patch.addBlockedBy) {
      const other = await findTaskById(b);
      if (!other || other.id === id || other.blocks.includes(id)) continue;
      other.blocks = [...other.blocks, id];
      other.updatedAt = Date.now();
      await saveTask(other);
    }
  }
  return next;
}

/** Hard delete. CC `deleteTask` parity (utils/tasks.ts:420-434): the deleted
 *  id is pruned from every surviving task's blocks/blockedBy so the task
 *  graph never points at a ghost (a stale blocker would otherwise surface as
 *  a permanent "blocked by" on TaskList). Returns true when the task existed. */
export async function deleteTask(id: string): Promise<boolean> {
  const t = await findTaskById(id);
  if (!t) return false;
  await unlink(taskFilePath(t.sessionId, t.id)).catch(() => undefined);
  taskIndex.delete(id);
  await ensureIndex();
  for (const other of [...taskIndex.values()]) {
    const blocks = other.blocks.includes(id) ? other.blocks.filter((x) => x !== id) : other.blocks;
    const blockedBy = other.blockedBy.includes(id) ? other.blockedBy.filter((x) => x !== id) : other.blockedBy;
    if (blocks === other.blocks && blockedBy === other.blockedBy) continue;
    other.blocks = blocks;
    other.blockedBy = blockedBy;
    other.updatedAt = Date.now();
    await saveTask(other);
  }
  return true;
}

/** Transition shorthand kept for CLI/API ergonomics. */
export async function transitionTask(id: string, status: TaskStatus): Promise<Task | null> {
  return updateTask(id, { status });
}

export async function getTaskStats() {
  const all = await listAllTasks();
  const count = (s: TaskStatus) => all.filter((t) => t.status === s).length;
  return {
    total: all.length,
    pending: count('pending'),
    in_progress: count('in_progress'),
    completed: count('completed'),
  };
}

// ─── CLI compat ─────────────────────────────────────────────────────

export async function showTask(id: string): Promise<void> {
  const t = await getTask(id);
  console.log(t ? JSON.stringify(t, null, 2) : `Task ${id} not found.`);
}

export async function listTasks(): Promise<void> {
  const tasks = await listAllTasks();
  if (!tasks.length) {
    console.log('No tasks.');
    return;
  }
  const emoji: Record<TaskStatus, string> = {
    pending: '○',
    in_progress: '●',
    completed: '✅',
  };
  for (const t of tasks) console.log(`  ${emoji[t.status]} [${t.id}] ${t.subject} — ${t.status}`);
}
