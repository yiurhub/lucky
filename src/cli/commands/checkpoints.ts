import { createInterface } from 'node:readline';
import { stdin as readStdin, stdout as writeStdout } from 'node:process';
import { Command } from 'commander';
import { getCheckpointManager } from '@/services/checkpoints/checkpoint-manager.js';

/** `lucky checkpoints status|list|restore|diff|prune|clear` — direct
 *  visibility and control over the whole-worktree snapshot store at
 *  ~/.lucky/checkpoints/. Mirrors `hermes checkpoints`. None of these need
 *  the agent running. */

function fmtBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let size = n || 0;
  for (const unit of units) {
    if (size < 1024 || unit === 'TB') {
      return unit === 'B' ? `${Math.round(size)} B` : `${size.toFixed(1)} ${unit}`;
    }
    size /= 1024;
  }
  return `${size.toFixed(1)} TB`;
}

function fmtAge(ts: number | null | undefined): string {
  if (!ts) return '—';
  const age = Date.now() / 1000 - ts;
  if (age < 0) return 'now';
  if (age < 60) return `${Math.floor(age)}s ago`;
  if (age < 3600) return `${Math.floor(age / 60)}m ago`;
  if (age < 86400) return `${Math.floor(age / 3600)}h ago`;
  return `${Math.floor(age / 86400)}d ago`;
}

async function cmdStatus(): Promise<void> {
  const info = await getCheckpointManager().status();
  console.log(`Checkpoint base: ${info.base}`);
  console.log(`Total size:      ${fmtBytes(info.totalSizeBytes)}`);
  console.log(`Projects:        ${info.projectCount}`);
  const projects = [...info.projects].sort((a, b) => (b.last_touch ?? 0) - (a.last_touch ?? 0));
  if (projects.length) {
    console.log();
    console.log(`  ${'WORKDIR'.padEnd(60)}  ${'COMMITS'.padStart(7)}  ${'LAST TOUCH'.padStart(12)}  STATE`);
    for (const p of projects.slice(0, 20)) {
      let wd = p.workdir || '(unknown)';
      if (wd.length > 60) wd = `…${  wd.slice(-59)}`;
      const state = p.exists ? 'live' : 'orphan';
      console.log(
        `  ${wd.padEnd(60)}  ${String(p.commits).padStart(7)}  ${fmtAge(p.last_touch).padStart(12)}  ${state}`
      );
    }
  }
}

function promptConfirm(prompt: string): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: readStdin, output: writeStdout });
    rl.question(prompt, (ans) => {
      rl.close();
      resolve(/^y(es)?$/i.test(ans.trim()));
    });
    rl.on('close', () => resolve(false)); // EOF → no
  });
}

export function createCheckpointsCommand(): Command {
  const cmd = new Command('checkpoints').description('Transparent filesystem snapshot store (whole-worktree rollback)');

  cmd
    .command('status')
    .description('Show total size, project count, and per-project breakdown')
    .action(async () => {
      try {
        await cmdStatus();
      } catch (e) {
        console.error((e as Error).message);
        process.exitCode = 1;
      }
    });

  cmd
    .command('list')
    .description('Alias for status')
    .action(async () => {
      try {
        await cmdStatus();
      } catch (e) {
        console.error((e as Error).message);
        process.exitCode = 1;
      }
    });

  cmd
    .command('restore')
    .arguments('<n-or-hash> [file]')
    .description(
      'Restore a working directory (or a single file within it) to a checkpoint. Takes a pre-rollback snapshot first.'
    )
    .option('--workdir <dir>', 'Working directory to restore (default: current directory)')
    .action(async (arg: string, file: string | undefined, options: { workdir?: string }) => {
      try {
        const workDir = options.workdir ?? process.cwd();
        const mgr = getCheckpointManager();
        const hash = await mgr.resolveSnapshot(workDir, arg);
        if (!hash) {
          console.error(`Checkpoint '${arg}' not found for ${workDir}`);
          process.exitCode = 1;
          return;
        }
        const res = await mgr.restore(hash, workDir, file);
        if (!res.success) {
          console.error(`Restore failed: ${res.error}`);
          process.exitCode = 1;
          return;
        }
        console.log(`Restored ${res.directory} to ${res.restoredTo} (${res.reason})`);
        if (res.file) console.log(`File: ${res.file}`);
      } catch (e) {
        console.error((e as Error).message);
        process.exitCode = 1;
      }
    });

  cmd
    .command('diff')
    .arguments('<n-or-hash>')
    .description('Preview the diff between a checkpoint and the current working tree')
    .option('--workdir <dir>', 'Working directory (default: current directory)')
    .action(async (arg: string, options: { workdir?: string }) => {
      try {
        const workDir = options.workdir ?? process.cwd();
        const mgr = getCheckpointManager();
        const hash = await mgr.resolveSnapshot(workDir, arg);
        if (!hash) {
          console.error(`Checkpoint '${arg}' not found for ${workDir}`);
          process.exitCode = 1;
          return;
        }
        const res = await mgr.diff(hash, workDir);
        if (!res.success) {
          console.error(`Diff failed: ${res.error}`);
          process.exitCode = 1;
          return;
        }
        if (res.stat) console.log(res.stat);
        if (res.diff) console.log(res.diff);
      } catch (e) {
        console.error((e as Error).message);
        process.exitCode = 1;
      }
    });

  cmd
    .command('prune')
    .description('Delete orphan/stale checkpoints and GC the store')
    .option('--retention-days <n>', 'Drop projects whose last_touch is older than N days', '7')
    .option(
      '--max-size-mb <n>',
      'After orphan/stale prune, drop oldest commits per project until total size <= this',
      '500'
    )
    .option('--keep-orphans', 'Skip deleting projects whose workdir no longer exists')
    .action(async (options: { retentionDays?: string; maxSizeMb?: string; keepOrphans?: boolean }) => {
      try {
        console.log('Pruning checkpoint store…');
        console.log(`  retention_days:    ${options.retentionDays ?? '7'}`);
        console.log(`  delete_orphans:    ${!options.keepOrphans}`);
        console.log(`  max_total_size_mb: ${options.maxSizeMb ?? '500'}`);
        console.log();
        const result = await getCheckpointManager().prune(
          Number(options.retentionDays ?? 7),
          Number(options.maxSizeMb ?? 500),
          !options.keepOrphans
        );
        console.log(`Scanned:         ${result.scanned}`);
        console.log(`Deleted orphan:  ${result.deletedOrphan}`);
        console.log(`Deleted stale:   ${result.deletedStale}`);
        console.log(`Errors:          ${result.errors}`);
        console.log(`Bytes reclaimed: ${fmtBytes(result.bytesFreed)}`);
      } catch (e) {
        console.error((e as Error).message);
        process.exitCode = 1;
      }
    });

  cmd
    .command('clear')
    .description('Delete the entire checkpoint base (all rollback history)')
    .option('-f, --force', 'Skip confirmation prompt')
    .action(async (options: { force?: boolean }) => {
      try {
        const mgr = getCheckpointManager();
        const info = await mgr.status();
        if (!info.totalSizeBytes) {
          console.log('Nothing to clear — checkpoint base does not exist.');
          return;
        }
        console.log(`This will delete the ENTIRE checkpoint base at ${info.base}`);
        console.log(`  size:        ${fmtBytes(info.totalSizeBytes)}`);
        console.log(`  projects:    ${info.projectCount}`);
        console.log();
        console.log('All rollback history for every working directory will be lost.');
        if (!options.force && !(await promptConfirm('Proceed?'))) {
          console.log('Aborted.');
          process.exitCode = 1;
          return;
        }
        const res = await mgr.clearAll();
        if (res.deleted) {
          console.log(`Cleared. Reclaimed ${fmtBytes(res.bytesFreed)}.`);
          return;
        }
        console.log('Could not clear checkpoint base (see logs).');
        process.exitCode = 2;
      } catch (e) {
        console.error((e as Error).message);
        process.exitCode = 1;
      }
    });

  // bare `lucky checkpoints` → status
  cmd.action(async () => {
    try {
      await cmdStatus();
    } catch (e) {
      console.error((e as Error).message);
      process.exitCode = 1;
    }
  });

  return cmd;
}
