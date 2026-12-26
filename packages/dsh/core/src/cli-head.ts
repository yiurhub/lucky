/** The dsh command head under the `lucky` name. dsh's own CLI launcher
 *  (`runCli`, the module behind dsh's bin) owns the launcher grammar and every
 *  verb; lucky only supplies the application-owned profile resolved against
 *  its own package as the install anchor — dsh's profile-boot shape for an app
 *  that ships its own plugin set. Inner arguments ride into `ctx.cmdlineArgs`.
 * @module lucky/cli/head
 */

import { readFileSync } from 'node:fs'
import { appPackageJson } from '@lucky/util-core/app-paths.js'
import { loadProfile, type Profile } from '@deepseek-ai/dsh-app-boot'
import { initializeProfileFromDefault, type ResolvedProfileRuntime } from '@deepseek-ai/dsh/profile-boot'
import { runCli } from '@deepseek-ai/dsh/lib/bin.js'

/** The launch profile a dsh invocation names, and the template that resets it. */
export interface LauncherProfile {
  /** Profile name: the bare first token dsh expands to `--profile`, or the flag value. */
  name?: string
  /** Shipped template named by `--from-default-profile`, when present. */
  fromDefault?: string
}

/** Scan only the launcher's own flag region — the same boundary dsh's parser
 *  stops at (the first unknown token starts the booted app's arguments) — for
 *  the profile name and reset template. Validation and dispatch stay dsh's. */
export function launcherProfile(argv: readonly string[]): LauncherProfile {
  const result: LauncherProfile = {}
  let i = 0
  const first = argv.at(0)
  if (first !== undefined && first !== 'plugin' && !first.startsWith('-')) {
    result.name = first
    i = 1
  }
  const valued = new Set(['--profile', '--patch', '--from-default-profile'])
  const switches = new Set(['--dump-config', '--dump-default-config', '--dump-config-schema', '-V', '--version'])
  while (i < argv.length) {
    const arg = argv[i]
    if (!arg.startsWith('-')) break
    const eq = arg.indexOf('=')
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    if (valued.has(flag)) {
      const value = eq === -1 ? argv.at(i + 1) : arg.slice(eq + 1)
      if (flag === '--profile' && value !== undefined) result.name = value
      if (flag === '--from-default-profile' && value !== undefined) result.fromDefault = value
      i += eq === -1 ? 2 : 1
      continue
    }
    if (switches.has(arg)) {
      i += 1
      continue
    }
    break
  }
  if (result.name === '') delete result.name
  if (result.fromDefault === '') delete result.fromDefault
  return result
}

/** One-shot verbs return with the exit code already set. Let an emptied loop
 *  exit at once; cut a lingering handle (pino's file destination) after the
 *  drain window without overriding the code the launcher chose. */
function drainExit(): void {
  setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref()
}

/** Run one `lucky` launcher invocation through dsh's CLI. The profile is loaded
 *  lazily so one-shot verbs (plugin, dumps, help, parse errors) never touch the
 *  profile store, and a profile boot owns the process lifetime. */
export async function runHead(argv: readonly string[]): Promise<void> {
  const anchor = appPackageJson()
  // `lucky` keeps its own version on the bare flag; every other launcher verb
  // (help, profile boot, plugin, dumps) is dsh's CLI verbatim.
  if (argv.length === 1 && (argv[0] === '-V' || argv[0] === '--version')) {
    let version = '0.0.0'
    try {
      const manifest = JSON.parse(readFileSync(anchor, 'utf8')) as { version?: unknown }
      if (typeof manifest.version === 'string') version = manifest.version
    } catch {
      /* unreadable anchor: keep the placeholder version */
    }
    process.stdout.write(`${version}\n`)
    drainExit()
    return
  }
  const { name, fromDefault } = launcherProfile(argv)
  let booted = false
  const profileWasBooted = (): boolean => booted
  let profile: Profile | undefined
  const resolvedProfile: ResolvedProfileRuntime | undefined = name === undefined
    ? undefined
    : {
      get profile() {
        booted = true
        if (profile === undefined) {
          if (fromDefault !== undefined && fromDefault !== '') {
            initializeProfileFromDefault(name, fromDefault)
          }
          profile = loadProfile('lucky', name, anchor)
        }
        return profile
      },
      installAnchor: anchor,
    }
  const saved = process.argv
  process.argv = [saved[0] ?? 'node', saved[1] ?? 'lucky', ...argv]
  try {
    await runCli(resolvedProfile === undefined ? {} : { resolvedProfile })
  } finally {
    process.argv = saved
  }
  if (!profileWasBooted()) {
    drainExit()
  }
}
