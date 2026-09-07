/**
 * The lucky command head — dsh's bin-mode dispatch under the `lucky` name.
 * The launcher modules (`runProfile`, `runPlugin`, `runDumpConfig`) are not
 * importable from `@deepseek-ai/dsh` (its bin self-executes and bundles the
 * grammar; only hash-named lib chunks remain), so this module loads those
 * chunks — the same glob pattern the embedded host and the old `lucky plugin`
 * command used — and mirrors bin.ts's switch. Inner arguments ride along
 * verbatim into the booted tree's `ctx.cmdlineArgs`, where the profile's app
 * plugins parse their own flag families.
 * @module lucky/cli/head
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { Context } from '@deepseek-ai/cordis';
import { healProfilesModuleFallback, loadLayeredEnv } from '@deepseek-ai/dsh-app-boot';
import { parseLuckyArgs } from './args.js';

/** runProfile's options — the same shape the dsh bin hands it. */
interface RunProfileOptions {
  environment: unknown;
  profile: string;
  patchFiles: string[];
  args: string[];
}

/** One hash-named dsh lib chunk, discovered by its export name. */
async function loadChunk<T>(exportName: string, pattern: RegExp): Promise<T> {
  const require = createRequire(import.meta.url);
  const libDir = join(require.resolve('@deepseek-ai/dsh/package.json'), '..', 'lib');
  const file = readdirSync(libDir)
    .filter((f) => pattern.test(f))
    .find((f) => readFileSync(join(libDir, f), 'utf8').includes(`export { ${exportName} }`));
  if (!file) throw new Error(`dsh ${exportName} module not found in @deepseek-ai/dsh/lib`);
  const mod = (await import(`file://${join(libDir, file).replaceAll('\\', '/')}`)) as Record<string, unknown>;
  return mod[exportName] as T;
}

/** Lucky's package.json — the heal anchor (mirrors the embedded host). */
function anchorPackageJson(): string {
  return fileURLToPath(new URL('../../package.json', import.meta.url));
}

/** Run one `lucky` launcher invocation: boot a profile, manage a profile's
 *  plugins, or print a composed profile tree. Help, version, and parse errors
 *  exit inside the parser; profile boots own the process lifetime. */
export async function runHead(argv: readonly string[]): Promise<void> {
  const invocation = parseLuckyArgs(argv);
  switch (invocation.mode) {
    case 'profile': {
      const runProfile = await loadChunk<(options: RunProfileOptions) => Promise<{ ctx: Context; shutdown: unknown }>>(
        'runProfile',
        /^profile-boot-.*\.js$/
      );
      // Heal lucky's own closure into the shared profile fallback so booted
      // rows that resolve @lucky/* packages find them (the profile-boot chunk
      // heals the dsh side itself).
      await healProfilesModuleFallback({ installAnchor: anchorPackageJson() });
      await runProfile({
        environment: loadLayeredEnv('dsh'),
        profile: invocation.profile,
        patchFiles: invocation.patches,
        args: invocation.args,
      });
      break;
    }
    case 'plugin': {
      const runPlugin = await loadChunk<(profile: string, args: readonly string[]) => number>(
        'runPlugin',
        /^plugin-.*\.js$/
      );
      process.exit(runPlugin(invocation.profile, invocation.args));
      break;
    }
    case 'dump-config': {
      const runDumpConfig = await loadChunk<(profile: string, defaultOnly: boolean, patches: string[]) => void>(
        'runDumpConfig',
        /^dump-config-.*\.js$/
      );
      runDumpConfig(invocation.profile, invocation.defaultOnly, invocation.patches);
      break;
    }
    default:
      invocation satisfies never;
  }
}
