import { Command } from 'commander';

const SESSION_OPTION = { flags: '-s, --session <id>', description: 'Session ID', defaultValue: 'main' };

/** `lucky cron list|add|stop|remove|toggle|get` — cron job lifecycle. */
export function createCronCommand(): Command {
  const cronCmd = new Command('cron');
  cronCmd.description('Cron job management commands');

  cronCmd
    .addCommand(
      new Command('list').description('List all cron jobs').action(async () => {
        const { listCronJobs } = await import('@/services/scheduler/cron.js');
        const jobs = await listCronJobs();
        jobs.forEach((j) =>
          console.log(`[${j.id}] ${j.name} | ${j.cron} | ${j.enabled ? 'on' : 'off'} | ${j.sessionId}`)
        );
      })
    )
    .addCommand(
      new Command('add')
        .arguments('<definition>')
        .option(SESSION_OPTION.flags, SESSION_OPTION.description, SESSION_OPTION.defaultValue)
        .option('-w, --workdir <path>', 'Working directory the job anchors to (defaults to session cwd)')
        .description('Add a cron job (name|cron|task)')
        .action(async (definition: string, options: { session: string; workdir?: string }) => {
          const { addCronJob } = await import('@/services/scheduler/cron.js');
          const [name, cron, task] = definition.split('|');
          if (!name || !cron || !task) {
            console.log('Format: name|cron|task (e.g. 喝水提醒|0 9 * * *|该喝水了)');
            return;
          }
          const id = await addCronJob(name, cron, task, options.session, { workdir: options.workdir });
          console.log(`Cron job created: ${id}`);
        })
    )
    .addCommand(
      new Command('stop').description('Stop all running cron jobs').action(async () => {
        const { stopAllCron } = await import('@/services/scheduler/cron.js');
        const count = stopAllCron();
        console.log(`Stopped ${count} running cron job(s)`);
      })
    )
    .addCommand(
      new Command('remove')
        .arguments('<id>')
        .description('Remove a cron job')
        .action(async (id: string) => {
          const { removeCronJob } = await import('@/services/scheduler/cron.js');
          await removeCronJob(id);
          console.log(`Cron job ${id} removed`);
        })
    )
    .addCommand(
      new Command('toggle')
        .arguments('<id> <enabled>')
        .description('Enable/disable a cron job (true/false)')
        .action(async (id: string, enabled: string) => {
          const { toggleCronJob } = await import('@/services/scheduler/cron.js');
          const j = await toggleCronJob(id, enabled === 'true');
          console.log(j ? `Cron ${j.name}: ${j.enabled ? 'enabled' : 'disabled'}` : `Job ${id} not found`);
        })
    )
    .addCommand(
      new Command('get')
        .arguments('[jobId]')
        .description('Get cron execution history')
        .action(async (jobId: string | undefined) => {
          const { listCronJobs, readCronRuns } = await import('@/services/scheduler/cron.js');
          if (jobId) {
            const runs = await readCronRuns(jobId);
            if (!runs.length) {
              console.log(`No execution history for job ${jobId}`);
              return;
            }
            runs.forEach((r) =>
              console.log(
                `[${new Date(r.ts).toLocaleString()}] ${r.ok ? 'OK' : 'ERROR'}${r.error ? `: ${r.error}` : ''} | ${r.durationMs}ms | usage: ${r.usage?.input ?? 0}/${r.usage?.output ?? 0} tokens${r.usage?.cost !== undefined ? ` | cost: $${r.usage.cost.toFixed(4)}` : ''}\n  ${r.result?.slice(0, 200) ?? '(no result)'}`
              )
            );
          } else {
            const jobs = await listCronJobs();
            if (!jobs.length) {
              console.log('No cron jobs configured');
              return;
            }
            for (const job of jobs) {
              const runs = await readCronRuns(job.id, 3);
              console.log(
                `${job.name} (${job.id}): ${job.enabled ? 'enabled' : 'disabled'} | last ${runs.length} runs:`
              );
              if (!runs.length) console.log('  (no history)');
              runs.forEach((r) =>
                console.log(
                  `  [${new Date(r.ts).toLocaleString()}] ${r.ok ? 'OK' : 'ERROR'} | ${r.durationMs}ms | usage: ${r.usage?.input ?? 0}/${r.usage?.output ?? 0} tokens${r.usage?.cost !== undefined ? ` | cost: $${r.usage.cost.toFixed(4)}` : ''}`
                )
              );
            }
          }
        })
    );

  return cronCmd;
}
