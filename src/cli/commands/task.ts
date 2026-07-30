import { Command } from "commander";

/** `lucky task list|show|pause|resume|cancel|stats` — task lifecycle. */
export function createTaskCommand(): Command {
  const taskCmd = new Command("task");
  taskCmd.description("Task management commands");

  taskCmd
    .command("list")
    .description("List all tasks")
    .option("-s, --status <status>", "Filter by status")
    .action(async (options) => {
      const { listAllTasks, listTasks } = await import("@/services/scheduler/task.js");
      if (options.status) {
        const tasks = listAllTasks(options.status as any);
        console.log(JSON.stringify(tasks, null, 2));
      } else {
        await listTasks();
      }
    });

  taskCmd
    .command("show")
    .arguments("<id>")
    .description("Show task details")
    .action(async (id: string) => {
      const { showTask } = await import("@/services/scheduler/task.js");
      await showTask(id);
    });

  taskCmd
    .command("pause")
    .arguments("<id>")
    .description("Pause a running task")
    .action(async (id: string) => {
      const { pauseTask } = await import("@/services/scheduler/task.js");
      const result = await pauseTask(id);
      console.log(result ? `Task ${id} paused` : `Task ${id} not found or not running`);
    });

  taskCmd
    .command("resume")
    .arguments("<id>")
    .description("Resume a paused task")
    .action(async (id: string) => {
      const { resumeTask } = await import("@/services/scheduler/task.js");
      const result = await resumeTask(id);
      console.log(result ? `Task ${id} resumed` : `Task ${id} not found or not paused`);
    });

  taskCmd
    .command("cancel")
    .arguments("<id>")
    .description("Cancel a task")
    .action(async (id: string) => {
      const { cancelTask } = await import("@/services/scheduler/task.js");
      const result = await cancelTask(id);
      console.log(result ? `Task ${id} cancelled` : `Task ${id} not found`);
    });

  taskCmd
    .command("stats")
    .description("Show task statistics")
    .action(async () => {
      const { getTaskStats } = await import("@/services/scheduler/task.js");
      console.log(JSON.stringify(await getTaskStats(), null, 2));
    });

  return taskCmd;
}