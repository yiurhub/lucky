#!/usr/bin/env node
import { errorMessage } from '@lucky/util-core/errors.js'
import { ensureUtf8Console } from '@lucky/util-core/console.js'
import logger from '@lucky/util-core/logger.js'
import { parseLaunchArgs } from '@lucky/boot-cli/args.js'
import { availableParallelism } from 'node:os'

ensureUtf8Console()

// Bump libuv's thread pool so fs/dns/crypto parallelism matches the host.
// Default size 4 starves any host with >4 cores during burst I/O (parallel
// session checkpoints, parallel persona reads). Setting before any fs/dns
// import is essential — the value is captured at module-load time.
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = String(Math.max(4, availableParallelism()))
}

// Entry point. All backing services — config, data dirs, persona, model,
// memory, knowledge, skills, agent, cron/task wiring — live in
// initCoreServices() and are shared with the HTTP API server
// (@lucky/api-server). Nothing entry-point-specific runs here.
const launch = parseLaunchArgs(process.argv.slice(2))
if (launch.warning !== undefined) console.log(launch.warning)
if (launch.permissionMode !== null) process.env.DSH_PERMISSION_MODE = launch.permissionMode
process.title = 'Lucky'

if (launch.surface === 'head') {
  // dsh command head — `lucky` replaces the `dsh` binary: web / plugin /
  // --profile / --patch / --dump-config, with anything after the launcher's
  // own flags handed to the booted profile's app plugins verbatim. No lucky
  // service boots here; the tree the profile composes owns the process.
  import('@lucky/boot-cli/head.js')
    .then(async ({ runHead }) => {
      await runHead(launch.argv)
    })
    .catch((e: unknown) => {
      logger('head').error({ err: e }, 'head failed')
      console.error(`[lucky] head failed: ${errorMessage(e)}`)
      process.exitCode = 1
    })
} else {
  // Lucky's own surfaces. `serve` is the API head — the HTTP API plus the
  // embedded dsh web host, and the head the desktop shell spawns. `web` is the
  // web head: the same backend with the web application document mounted at
  // `/`, which announces its URL and hands it to the default browser. Default
  // with no arguments is `serve`; the explicit token stays so existing
  // launchers/scripts that spawn `lucky serve` keep working.
  const web = launch.surface === 'web'
  const name = web ? 'web' : 'serve'
  import('@lucky/bootstrap')
    .then(async ({ initCoreServices }) => {
      try {
        await initCoreServices()
      } catch (e) {
        console.log('Core:', errorMessage(e))
      }
      const { serve } = await import('@lucky/api-server/server.js')
      await serve({ web, noOpen: launch.noOpen })
    })
    .catch(async (e: unknown) => {
      logger(name).error({ err: e }, `${name} failed`)
      // Both: the canonical file holds the record, and stderr is where the
      // desktop supervisor's `[backend]` capture reads a boot failure from —
      // it never opens the log.
      console.error(`[lucky] ${name} failed: ${errorMessage(e)}`)
      // A desktop-spawned child reports the same failure over its IPC channel.
      const { sendFatal } = await import('@lucky/api-server/desktop-channel.js')
      await sendFatal(`lucky ${name} failed: ${errorMessage(e)}`, e instanceof Error ? e.stack : undefined)
      process.exitCode = 1
    })
}
