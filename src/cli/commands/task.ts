import { Command } from 'commander';

/** `lucky task list|show|delete|stats` — CC-parity todo list. */
export function createTaskCommand(): Command {
  const taskCmd = new Command('task');
  taskCmd.description('Task management commands');

  taskCmd
    .command('list')
    .description('List all tasks')
    .option('-s, --status <status>', 'Filter by status')
    .action(async (options) => {
      const { listAllTasks, listTasks } = await import('@/services/scheduler/task.js');
      if (options.status) {
        const tasks = await listAllTasks(undefined, options.status as any);
        console.log(JSON.stringify(tasks, null, 2));
      } else {
        await listTasks();
      }
    });

  taskCmd
    .command('show')
    .arguments('<id>')
    .description('Show task details')
    .action(async (id: string) => {
      const { showTask } = await import('@/services/scheduler/task.js');
      await showTask(id);
    });

  taskCmd
    .command('delete')
    .arguments('<id>')
    .description('Delete a task')
    .action(async (id: string) => {
      const { deleteTask } = await import('@/services/scheduler/task.js');
      const ok = await deleteTask(id);
      console.log(ok ? `Task ${id} deleted` : `Task ${id} not found`);
    });

  taskCmd
    .command('stats')
    .description('Show task statistics')
    .action(async () => {
      const { getTaskStats } = await import('@/services/scheduler/task.js');
      console.log(JSON.stringify(await getTaskStats(), null, 2));
    });

  return taskCmd;
}
