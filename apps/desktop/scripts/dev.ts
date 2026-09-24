/** Build and launch the unpackaged Electron shell (dsh desktop's
 *  `scripts/dev.ts`). The shell (main + preload) is built with `tsc` + `tsdown`;
 *  the shell then starts the backend, which serves the web application, and the
 *  windows load that application at its own address — there is no separate dev
 *  server, the way dsh's own desktop development has none: `pnpm dev:web` keeps
 *  the web app and every lib rebuilt on source change (vite's watch build, dsh's
 *  own loop), and the backend announces each rebuild so the windows reload
 *  themselves onto it. */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { ensureUtf8Console } from '@lucky/util-core/console.js'

const APP_ROOT = resolve(import.meta.dirname, '..')

function run(command: string, args: readonly string[], env = process.env): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: APP_ROOT, env, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0) resolvePromise()
      else reject(new Error(`desktop development: ${command} ${args.join(' ')} exited ${String(code)}`))
    })
  })
}

/** Run one of this package's scripts through the invoking package manager.
 *  pnpm installs either as a JS entry (`.cjs`) or, on Windows, as a standalone
 *  executable — node can only run the first, so the exe is spawned directly. */
async function runScript(script: string): Promise<void> {
  const manager = process.env.npm_execpath
  if (manager === undefined || manager === '') {
    throw new Error('desktop development: invoke this launcher through a pnpm package command')
  }
  const runsOnNode = /\.(?:c|m)?js$/.test(manager)
  await run(runsOnNode ? process.execPath : manager, runsOnNode ? [manager, 'run', script] : ['run', script])
}

async function launchElectron(): Promise<number> {
  const require = createRequire(import.meta.url)
  const electron: unknown = require('electron')
  if (typeof electron !== 'string') throw new Error('desktop development: the electron executable is unavailable')
  const child = spawn(electron, [APP_ROOT], {
    cwd: APP_ROOT,
    env: process.env,
    stdio: 'inherit',
  })
  return new Promise((resolvePromise, reject) => {
    child.once('error', reject)
    child.once('exit', (code) =>{  resolvePromise(code ?? 0) })
  })
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { 'skip-build': { type: 'boolean', default: false } } })
  if (!values['skip-build']) await runScript('build:shell')

  for (const required of ['lib/main.js', 'lib/preload.cjs']) {
    if (!existsSync(resolve(APP_ROOT, required))) {
      throw new Error(`desktop development: ${required} is missing — run without --skip-build`)
    }
  }

  process.exitCode = await launchElectron()
}

// This launcher owns the console every child prints into (tsc, the Electron GUI
// binary, which cannot reliably change a code page itself).
ensureUtf8Console()
await main()
