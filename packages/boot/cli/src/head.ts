/**
 * The lucky command head — dsh's bin-mode dispatch under the `lucky` name.
 * `runProfile` rides its own package subpath; `runPlugin` and `runDumpConfig`
 * are not exported (`@deepseek-ai/dsh`'s bin self-executes and bundles the
 * grammar, leaving only hash-named lib chunks), so those two are loaded by
 * globbing their export name — the same pattern the old `lucky plugin`
 * command used. Inner arguments ride along verbatim into the booted tree's
 * `ctx.cmdlineArgs`, where the profile's app plugins parse their own flag
 * families.
 * @module lucky/cli/head
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { appPackageJson } from '@lucky/util-core/app-paths.js'
import { loadLayeredEnv, loadProfile } from '@deepseek-ai/dsh-app-boot'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { parseLuckyArgs } from './args.js'

/** One hash-named dsh lib chunk, discovered by its export name. */
async function loadChunk<T>(exportName: string, pattern: RegExp): Promise<T> {
  const require = createRequire(import.meta.url)
  const libDir = join(require.resolve('@deepseek-ai/dsh/package.json'), '..', 'lib')
  const file = readdirSync(libDir)
    .filter(f => pattern.test(f))
    .find(f => readFileSync(join(libDir, f), 'utf8').includes(`export { ${exportName} }`))
  if (!file) throw new Error(`dsh ${exportName} module not found in @deepseek-ai/dsh/lib`)
  const mod = (await import(`file://${join(libDir, file).replaceAll('\\', '/')}`)) as Record<string, unknown>
  return mod[exportName] as T
}

/** Run one `lucky` launcher invocation: boot a profile, manage a profile's
 *  plugins, or print a composed profile tree. Help, version, and parse errors
 *  exit inside the parser; profile boots own the process lifetime. */
export async function runHead(argv: readonly string[]): Promise<void> {
  const invocation = parseLuckyArgs(argv)
  switch (invocation.mode) {
    case 'profile': {
      // The profile loads against lucky's own package as the install anchor,
      // dsh's shape for an application that owns its plugin set: the anchor is
      // what resolves the overlay's `@lucky/*` rows from this tree.
      const installAnchor = appPackageJson()
      const profile = loadProfile('lucky', invocation.profile, installAnchor)
      await runProfile({
        environment: loadLayeredEnv('dsh'),
        profile: invocation.profile,
        resolvedProfile: { profile, installAnchor },
        patchFiles: invocation.patches,
        args: invocation.args,
      })
      break
    }
    case 'plugin': {
      // dsh's own signature is async (`runPlugin(profile, args): Promise<number>`),
      // and `process.exit` only takes a number: the awaited value is the code.
      const runPlugin = await loadChunk<(profile: string, args: readonly string[]) => Promise<number>>(
        'runPlugin',
        /^plugin-.*\.js$/,
      )
      process.exit(await runPlugin(invocation.profile, invocation.args))
      break
    }
    case 'dump-config': {
      const runDumpConfig = await loadChunk<(profile: string, defaultOnly: boolean, patches: string[]) => void>(
        'runDumpConfig',
        /^dump-config-.*\.js$/,
      )
      runDumpConfig(invocation.profile, invocation.defaultOnly, invocation.patches)
      break
    }
    default:
      invocation satisfies never
  }
}
