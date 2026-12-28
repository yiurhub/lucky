/**
 * Process helpers shared by the release scripts: the release steps drive `git`
 * and `pnpm`, and each needs captured output or a fail-on-non-zero exit.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Where and with what environment a release step runs a command. */
export interface RunOptions {
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
}

/**
 * Run a command, capture its standard output, and fail on a non-zero exit.
 * @param command - executable name.
 * @param args - command arguments.
 * @param options - working directory and environment.
 * @returns The trimmed standard output.
 */
export function capture(command: string, args: readonly string[], options: RunOptions = {}): string {
  const result = spawnSync(command, [...args], { cwd: options.cwd, env: options.env, encoding: 'utf8' })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with ${String(result.status)}:\n${result.stdout}\n${result.stderr}`)
  }
  return result.stdout.trim()
}

/**
 * Return whether Node started the given module as the process entry point.
 * @param moduleUrl - the caller's `import.meta.url`.
 * @returns True when Node started this module.
 */
export function isEntry(moduleUrl: string): boolean {
  const invoked = process.argv.at(1)
  if (invoked === undefined) return false
  return realpathSync(invoked) === realpathSync(fileURLToPath(moduleUrl))
}

/**
 * Resolve pnpm as a command prefix that spawns without a shell. On Windows the
 * `pnpm` shim is a `.cmd` batch file, which `spawnSync` refuses to run unless a
 * shell interprets it, so the prefix runs pnpm's own entry with the current
 * Node instead: the entry that launched this script when a run-script did (a
 * JavaScript file, or pnpm's native executable), or the workspace's own pnpm
 * dependency otherwise. pnpm's manifest does not export its bin entry, so the
 * dependency is located on disk rather than through module resolution.
 * @returns Command and leading arguments to prepend before pnpm's arguments.
 */
export function pnpmCommand(): readonly [command: string, ...args: string[]] {
  const execpath = process.env.npm_execpath
  // `npm run` and `yarn run` set this too, and handing pnpm's arguments to either would write a different lockfile.
  if (execpath !== undefined && /[\\/]pnpm[\\/]/u.test(execpath) && !/\.(?:cmd|bat|ps1)$/iu.test(execpath)) return [execpath]
  for (let directory = dirname(fileURLToPath(import.meta.url)); ; directory = dirname(directory)) {
    const entry = join(directory, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs')
    if (existsSync(entry)) return [process.execPath, entry]
    if (dirname(directory) === directory) break
  }
  // Windows resolves a bare `pnpm` to a batch shim that spawnSync cannot start, so say that rather than fail later.
  if (process.platform === 'win32') {
    throw new Error('release: cannot locate pnpm\'s JavaScript entry; run this through a pnpm script or install workspace dependencies')
  }
  return ['pnpm']
}
