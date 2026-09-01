import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Command } from 'commander';

/** `lucky plugin --profile <env> add <target>` — dsh's profile plugin
 *  manager under the lucky command head. Forwards verbatim to dsh's
 *  `runPlugin` (the same code path `dsh plugin` uses: init profile →
 *  `pnpm <args…>` in the profile dir → reconcile `dsh.profile.bundles`
 *  against the installed state), so anything dsh accepts — add / remove /
 *  update / list, registry names, git specs, relative paths — behaves
 *  identically here. Exit code is pnpm's.
 *
 *  The module ships as a hash-named chunk (`lib/plugin-*.js`) with no
 *  exports-map subpath, so it is discovered by globbing the package's lib
 *  dir — the hashed name changes between releases. */
async function loadRunPlugin(): Promise<(profile: string, args: string[]) => Promise<number> | number> {
  const require = createRequire(import.meta.url);
  const libDir = join(require.resolve('@deepseek-ai/dsh/package.json'), '..', 'lib');
  const chunk = readdirSync(libDir).find((f) => /^plugin-.*\.js$/.test(f));
  if (!chunk) throw new Error('dsh plugin module not found in @deepseek-ai/dsh/lib');
  const mod = (await import(`file://${join(libDir, chunk).replaceAll('\\', '/')}`)) as {
    runPlugin: (profile: string, args: string[]) => Promise<number> | number;
  };
  return mod.runPlugin;
}

export function createPluginCommand(): Command {
  const cmd = new Command('plugin');
  cmd
    .description('Manage dsh profile plugins (pnpm forwarder — same as `dsh plugin`)')
    .option('--profile <name>', 'dsh profile to manage', 'lucky')
    .allowUnknownOption()
    .arguments('[pnpmArgs...]')
    .action(async (pnpmArgs: string[], options: { profile?: string }) => {
      // Commander strips parsed options (--profile is ours); everything
      // else — the pnpm subcommand and its flags — reaches pnpm verbatim.
      const runPlugin = await loadRunPlugin();
      const code = await runPlugin(options.profile ?? 'lucky', pnpmArgs);
      process.exitCode = code;
    });
  return cmd;
}
