#!/usr/bin/env node
/** lucky — the command-line entry (dsh's apps/cli shape). `serve`, `web` and
 *  `desktop` are lucky's own surfaces; every other invocation is dsh's
 *  launcher grammar, handed to the configured agent runtime's CLI head.
 * @module lucky/bin
 */

import { availableParallelism } from 'node:os'
import { parseLaunchArgs } from '@lucky/boot-cli/args.js'
import { ensureUtf8Console } from '@lucky/util-core/console.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { launchDesktop } from './desktop.js'

/** Run one lucky invocation: install the launch environment, then dispatch to
 *  the desktop dev launcher, dsh's command head, or lucky's service surfaces. */
export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  // `desktop` is the workspace dev launcher (`lucky`'s own token, read before
  // any other arg handling so its flags reach the dev script verbatim).
  if (argv[0] === 'desktop') {
    await launchDesktop(argv.slice(1))
    return
  }

  ensureUtf8Console()
  // Bump libuv's thread pool so fs/dns/crypto parallelism matches the host.
  // Default size 4 starves any host with >4 cores during burst I/O (parallel
  // session checkpoints, parallel persona reads). Setting before any fs/dns
  // import is essential — the value is captured at module-load time.
  if (!process.env.UV_THREADPOOL_SIZE) {
    process.env.UV_THREADPOOL_SIZE = String(Math.max(4, availableParallelism()))
  }

  const launch = parseLaunchArgs(argv)
  if (launch.warning !== undefined) console.log(launch.warning)
  if (launch.permissionMode !== null) process.env.DSH_PERMISSION_MODE = launch.permissionMode
  process.title = 'Lucky'

  if (launch.surface === 'head') {
    // dsh command head — `lucky` replaces `dsh`: web / plugin / --profile /
    // --patch / --dump-config, with anything after the launcher's own flags
    // handed to the booted profile's app plugins verbatim. No lucky service
    // boots here; the tree the profile composes owns the process.
    try {
      const { runHead } = await import('@lucky/boot-cli/head.js')
      await runHead(launch.argv)
    } catch (error: unknown) {
      const { default: logger } = await import('@lucky/util-core/logger.js')
      logger('head').error({ err: error }, 'head failed')
      console.error(`[lucky] head failed: ${errorMessage(error)}`)
      process.exitCode = 1
    }
    return
  }

  // Lucky's own surfaces. `serve` is the API head — the HTTP API plus the
  // embedded dsh web host, and the head the desktop shell spawns. `web` is the
  // web head: the same backend with the web application document mounted at
  // `/`, which announces its URL and hands it to the default browser. Default
  // with no arguments is `serve`.
  const web = launch.surface === 'web'
  const name = web ? 'web' : 'serve'
  try {
    const { initCoreServices } = await import('@lucky/bootstrap')
    try {
      await initCoreServices()
    } catch (error: unknown) {
      console.log('Core:', errorMessage(error))
    }
    const { serve } = await import('@lucky/api-server/server.js')
    await serve({ web, noOpen: launch.noOpen })
  } catch (error: unknown) {
    const { default: logger } = await import('@lucky/util-core/logger.js')
    logger(name).error({ err: error }, `${name} failed`)
    // Both: the canonical file holds the record, and stderr is where the
    // desktop supervisor's `[backend]` capture reads a boot failure from —
    // it never opens the log.
    console.error(`[lucky] ${name} failed: ${errorMessage(error)}`)
    // A desktop-spawned child reports the same failure over its IPC channel.
    const { sendFatal } = await import('@lucky/api-server/desktop-channel.js')
    await sendFatal(`lucky ${name} failed: ${errorMessage(error)}`, error instanceof Error ? error.stack : undefined)
    process.exitCode = 1
  }
}

if (import.meta.main) {
  await runCli()
}
