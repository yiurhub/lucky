/** `lucky desktop` — the workspace's Electron development launcher. Packaged
 *  installs launch the shell directly; the dev token spawns the desktop
 *  package's own dev script with the arguments after `desktop`. */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { errorMessage } from '@lucky/util-core/errors.js'

/** The desktop dev script under the repository root — three directories above
 *  both the source entry and the built `lib/` entry. */
export function desktopDevScriptPath(root = resolve(import.meta.dirname, '..', '..', '..')): string {
  return join(root, 'apps', 'desktop', 'scripts', 'dev.ts')
}

/** Spawn the desktop dev launcher and wait for the Electron shell to exit. */
export function launchDesktop(args: readonly string[]): Promise<void> {
  const root = resolve(import.meta.dirname, '..', '..', '..')
  const script = desktopDevScriptPath(root)
  if (!existsSync(script)) {
    console.error('Failed to start desktop: the desktop development launcher is unavailable in this install')
    process.exitCode = 1
    return Promise.resolve()
  }
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], {
      stdio: 'inherit',
      cwd: root,
    })
    child.once('error', (error) => {
      console.error('Failed to start desktop:', errorMessage(error))
      process.exitCode = 1
      resolvePromise()
    })
    child.once('exit', (code) => {
      process.exitCode = code ?? 0
      resolvePromise()
    })
  })
}
