// Task tools — list/create/cancel session-scoped tasks. The task state
// machine lives at @/services/task.js; these are the LangChain tool wrappers.
import { z } from "zod";
import { basename } from "path";
import { lcTool, ToolMeta } from "@/agents/core/tool.js";
import { DEFAULT_SESSION } from "@/agents/core/state.js";

export const taskListTool = ToolMeta({ displayKeys: [], readOnly: true })(
  lcTool(
    async (_args: Record<string, never>, config?: any) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const { listAllTasks } = await import("@/services/scheduler/task.js");
      // Session-scoped: only tasks this session created. id first so task_remove
      // can lift it directly; status is the lifecycle verb.
      const tasks = (await listAllTasks()).filter((t) => t.sessionId === sid);
      if (!tasks.length) return "No tasks in this session.";
      return tasks
        .map((t) => `[${t.id}] ${t.name} | ${t.status} | ${new Date(t.createdAt).toISOString().slice(0, 19)}${t.cwd ? ` | dir: ${basename(t.cwd)}` : ""} | ${t.description.slice(0, 100)}`)
        .join("\n");
    },
    {
      name: "task_list",
      description:
        "List the tasks created in the current session with id, name, lifecycle status (pending/running/paused/completed/failed/cancelled), and description. " +
        "Use before task_remove to find ids. One line per task.",
      schema: z.object({}),
    },
  ),
);

export const taskAddTool = ToolMeta({ displayKeys: ["name"], mutates: true })(
  lcTool(
    async ({ name, description }: { name: string; description: string }, config?: any) => {
      const { createTask } = await import("@/services/scheduler/task.js");
      // Pass RunnableConfig directly — task service extracts sessionId + threadId
      const task = await createTask(config, name, description, undefined, config?.configurable?.cwd);
      const now = new Date().toISOString();
      return `Task created — id: ${task.id} | name: ${task.name} | status: ${task.status} | created: ${now} | workdir: ${task.cwd}`;
    },
    {
      name: "task_add",
      description:
        "Create a new task in the task queue for structured work tracking. " +
        "Tasks follow a lifecycle state machine: pending → running → paused → pending (resume), " +
        "or pending → cancelled, or running → completed/failed. " +
        "Each task is automatically scoped to the current session (derived from runtime config), " +
        "runs anchored to the session's working directory, and is assigned a unique ID for subsequent lifecycle operations. " +
        "Use this tool when the user asks to create a task, schedule work, set up a tracker, " +
        "or organize a unit of work that needs explicit lifecycle management. " +
        "Tasks persist across conversations within the same session and can be listed, " +
        "started, paused, resumed, completed, cancelled, or deleted via the task service. " +
        "Returns a JSON object with the task ID, status (initially 'pending'), and name.",
      schema: z.object({
        name: z
          .string()
          .describe(
            "A concise, human-readable name for the task. " +
              "This serves as the primary identifier in task listings and status reports. " +
              "Be specific and actionable. For example: 'Refactor auth middleware', " +
              "'Add unit tests for UserService', or 'Review PR #42'.",
          ),
        description: z
          .string()
          .describe(
            "Detailed description of what the task involves. " +
              "Use this for requirements, context, or acceptance criteria. " +
              "If the task is simple, repeat the name or leave a short note.",
          ),
      }),
    },
  ),
);

export const taskRemoveTool = ToolMeta({ displayKeys: ["id"], mutates: true })(
  lcTool(
    async ({ id }: { id: string }) => {
      const { cancelTask } = await import("@/services/scheduler/task.js");
      // The task store is a state machine with no hard delete; "remove" cancels
      // (transitions to terminal 'cancelled'). Only non-terminal tasks can move.
      const t = await cancelTask(id);
      if (!t) return `Task ${id} not found or already in a terminal state.`;
      return `Task cancelled — id: ${t.id} | name: ${t.name} | status: ${t.status}`;
    },
    {
      name: "task_remove",
      description:
        "Remove a task from the active set. The task store has no hard delete, so this cancels it — transitioning to terminal status 'cancelled'. " +
        "Tasks already completed/failed/cancelled are unaffected. Find the id with task_list first.",
      schema: z.object({
        id: z.string().describe("The task id (from task_list)."),
      }),
    },
  ),
);
