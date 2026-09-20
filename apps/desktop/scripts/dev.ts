/** Build and launch the unpackaged Electron shell against the web app's dev
 *  server (dsh desktop's `scripts/dev.ts`). The shell (main + preload) is built
 *  with `tsc` + `tsdown`; the web app runs on its own vite server, which the
 *  shell loads because `ELECTRON_RENDERER_URL` is set — the same switch a
 *  packaged run leaves unset, loading `lucky-app://app/` instead. */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { ensureUtf8Console } from '@lucky/util-core/console.js'
import { WEB_PORT } from '@lucky/contracts/app-config.js'

const APP_ROOT = resolve(import.meta.dirname, '..')
const WEB_ROOT = resolve(APP_ROOT, '..', 'web')
const RENDERER_PORT = Number(process.env.LUCKY_RENDERER_PORT ?? WEB_PORT)
const RENDERER_URL = `http://localhost:${String(RENDERER_PORT)}`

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

/** Poll the renderer's dev server until it answers, so electron never loads a
 *  URL that is not serving yet. Bounded: a server that never comes up fails the
 *  launch instead of hanging it. */
async function waitForRenderer(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(1_000) })
      return
    } catch {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 200))
    }
  }
  throw new Error(`desktop development: the renderer never answered at ${url}`)
}

async function launchElectron(): Promise<number> {
  const require = createRequire(import.meta.url)
  const electron: unknown = require('electron')
  if (typeof electron !== 'string') throw new Error('desktop development: the electron executable is unavailable')
  const child = spawn(electron, [APP_ROOT], {
    cwd: APP_ROOT,
    env: { ...process.env, ELECTRON_RENDERER_URL: RENDERER_URL },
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

  // The web app's own vite server, in this process's child so it dies with the
  // launcher rather than outliving it on a pinned port. Located from the web
  // app's manifest: the package declares the binary but does not export it.
  const require = createRequire(join(WEB_ROOT, 'package.json'))
  const viteBin = resolve(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js')
  const vite = spawn(process.execPath, [viteBin], {
    cwd: WEB_ROOT,
    env: process.env,
    stdio: 'inherit',
  })
  try {
    await waitForRenderer(RENDERER_URL)
    process.exitCode = await launchElectron()
  } finally {
    vite.kill()
  }
}

// This launcher owns the console every child prints into (tsc, vite, the
// Electron GUI binary, which cannot reliably change a code page itself).
ensureUtf8Console()
await main()
