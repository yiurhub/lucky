// Task tools — CC-parity structured todo list. Tasks are tracking entries,
// not background execution units: TaskCreate / TaskUpdate / TaskList just
// create/update/read items. Nothing runs automatically — the agent decides
// in a later turn whether/how to act.
import { z } from 'zod';
import { lcTool, ToolMeta } from '@/agents/core/tool.js';
import { DEFAULT_SESSION } from '@/agents/core/state.js';

export const taskListTool = ToolMeta({ displayKeys: [], readOnly: true })(
  lcTool(
    async (_args: Record<string, never>, config?: any) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const { listAllTasks } = await import('@/services/scheduler/task.js');
      const tasks = (await listAllTasks(sid)).filter((t) => !(t.metadata as any)?._internal);
      if (!tasks.length) return 'No tasks in this session.';
      return tasks
        .map(
          (t) =>
            `[${t.id}] ${t.subject} | ${t.status}${t.owner ? ` | owner: ${t.owner}` : ''}${t.blockedBy.length ? ` | blocked by: ${t.blockedBy.join(', ')}` : ''}${t.description ? ` | ${t.description.slice(0, 100)}` : ''}`
        )
        .join('\n');
    },
    {
      name: 'task_list',
      description:
        'List the tasks in the current session with id, subject, status, owner, and description. ' +
        'Use before task_update / task_delete to find ids. One line per task.',
      schema: z.object({}),
    }
  )
);

export const taskCreateTool = ToolMeta({ displayKeys: ['subject'], mutates: true })(
  lcTool(
    async (
      {
        subject,
        description,
        activeForm,
        metadata,
      }: { subject: string; description: string; activeForm?: string; metadata?: Record<string, unknown> },
      config?: any
    ) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const { createTask } = await import('@/services/scheduler/task.js');
      const task = await createTask(sid, subject, description, metadata);
      if (activeForm)
        {await import('@/services/scheduler/task.js').then(({ updateTask }) => updateTask(task.id, { activeForm }));}
      return `Task created — id: ${task.id} | subject: ${task.subject} | status: pending`;
    },
    {
      name: 'task_create',
      description:
        "Create a task in the current session's task list for structured work tracking. " +
        'Tasks are tracking entries, not background execution — nothing runs automatically; ' +
        'the agent works on them in later turns. ' +
        'Use for any unit of work that needs explicit tracking: a feature, a fix, a sub-task. ' +
        'Returns the task ID for subsequent task_update / task_delete operations.',
      schema: z.object({
        subject: z.string().describe('A brief title for the task'),
        description: z.string().describe('What needs to be done'),
        activeForm: z
          .string()
          .optional()
          .describe("Present continuous form shown when in_progress (e.g. 'Running tests')"),
        metadata: z.record(z.string(), z.unknown()).optional().describe('Arbitrary metadata to attach to the task'),
      }),
    }
  )
);

export const taskUpdateTool = ToolMeta({ displayKeys: ['taskId', 'status'], mutates: true })(
  lcTool(
    async ({
      taskId,
      subject,
      description,
      activeForm,
      status,
      addBlocks,
      addBlockedBy,
      metadata,
    }: {
      taskId: string;
      subject?: string;
      description?: string;
      activeForm?: string;
      status?: 'pending' | 'in_progress' | 'completed' | 'deleted';
      addBlocks?: string[];
      addBlockedBy?: string[];
      metadata?: Record<string, unknown>;
    }) => {
      const { updateTask, deleteTask, getTask } = await import('@/services/scheduler/task.js');
      const existing = await getTask(taskId);
      if (!existing) return `Task ${taskId} not found.`;
      if (status === 'deleted') {
        await deleteTask(taskId);
        return `Task removed — id: ${taskId}`;
      }
      const updated = await updateTask(taskId, {
        subject,
        description,
        activeForm,
        status,
        addBlocks,
        addBlockedBy,
        metadata,
      });
      return updated
        ? `Task updated — id: ${taskId} | subject: ${updated.subject} | status: ${updated.status}`
        : `Task ${taskId} not found.`;
    },
    {
      name: 'task_update',
      description:
        "Update a task's fields: subject, description, status (pending/in_progress/completed), " +
        "or dependencies. Status 'deleted' removes the task. Find the id with task_list first.",
      schema: z.object({
        taskId: z.string().describe('The task id (from task_list)'),
        subject: z.string().optional().describe('New subject for the task'),
        description: z.string().optional().describe('New description for the task'),
        activeForm: z.string().optional().describe('Present continuous form when in_progress'),
        status: z
          .enum(['pending', 'in_progress', 'completed', 'deleted'])
          .optional()
          .describe("New status; 'deleted' removes the task"),
        addBlocks: z.array(z.string()).optional().describe('Task IDs this task blocks'),
        addBlockedBy: z.array(z.string()).optional().describe('Task IDs that block this task'),
        metadata: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('Metadata to merge; a null value deletes the key'),
      }),
    }
  )
);

export const taskDeleteTool = ToolMeta({ displayKeys: ['taskId'], mutates: true })(
  lcTool(
    async ({ taskId }: { taskId: string }) => {
      const { deleteTask } = await import('@/services/scheduler/task.js');
      const ok = await deleteTask(taskId);
      return ok ? `Task removed — id: ${taskId}` : `Task ${taskId} not found.`;
    },
    {
      name: 'task_delete',
      description: 'Permanently delete a task by id. Find the id with task_list first. Irreversible.',
      schema: z.object({
        taskId: z.string().describe('The task id (from task_list)'),
      }),
    }
  )
);
