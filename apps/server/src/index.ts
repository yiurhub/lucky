#!/usr/bin/env node
import { errorMessage } from '@lucky/util-core/errors.js'
import { ensureUtf8Console } from '@lucky/util-core/console.js'
import logger from '@lucky/util-core/logger.js'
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
// memory, knowledge, skills, external MCP tools, agent, cron/task wiring —
// live in initCoreServices() and are shared with the HTTP API server
// (src/api/server.ts). Nothing entry-point-specific runs here for the MCP
// layer: external MCP tools load inside initCoreServices() so every entry
// point sees them.
async function initServices() {
  try {
    const { initCoreServices } = await import('@lucky/bootstrap')
    await initCoreServices()
  } catch (e) {
    console.log('Core:', errorMessage(e))
  }
}

// Start
const args = process.argv.slice(2)

// --dangerously-skip-permissions (Claude Code parity): start the process
// in bypass-permissions mode. Read globally here; initServices() applies
// it. Lives outside the serve/head branch so it covers BOTH entry points.
const DANGER_FLAGS = new Set(['--dangerously-skip-permissions'])
const dangerouslySkipPermissions = args.some(a => DANGER_FLAGS.has(a))

// --permission-mode <mode> (Claude Code parity): default|plan|acceptEdits|
// bypassPermissions. --dangerously-skip-permissions takes precedence.
//
// Both flags are a mapping onto DSH's OWN switch, which is the environment
// variable its composition reads: `DSH_PERMISSION_MODE` is the preset name
// (`read-only` / `workspace-write` / `danger-full-access`) and the sandbox and
// approval rows in dsh-base's patch take the sandbox mode and the approval
// policy from it — `danger-full-access` being the one that never asks. The
// tree is composed when the host boots, so the value has to be in the
// environment by then; a lucky-side mode store could only be a second opinion
// nothing gates on, which is what these flags used to write.
function permissionModeFromFlags(): { mode: string | null; warning?: string } {
  if (dangerouslySkipPermissions) return { mode: 'danger-full-access' }
  const i = args.findIndex(a => a === '--permission-mode' || a.startsWith('--permission-mode='))
  if (i === -1) return { mode: null }
  const raw = args[i].startsWith('--permission-mode=') ? args[i].slice('--permission-mode='.length) : args[i + 1]
  const m = raw.toLowerCase().replace(/[_\s]/g, '-')
  if (!m) return { mode: null }
  if (['bypasspermissions', 'bypass-permissions'].includes(m)) return { mode: 'danger-full-access' }
  if (m === 'default') return { mode: 'workspace-write' }
  // CC's two remaining modes name gates dsh does not have: `acceptEdits` wants
  // edits allowed with commands still asked (dsh's approval is a closed
  // ask|never union, and the preset table has three bundles), and `plan` is
  // dsh's own separate plan-mode service, not a sandbox/approval pair.
  if (['acceptedits', 'accept-edits', 'plan'].includes(m)) {
    return { mode: 'workspace-write', warning: `--permission-mode ${raw} has no dsh permission preset; using workspace-write` }
  }
  return { mode: null, warning: `Unknown --permission-mode "${raw}" (expected default|plan|acceptEdits|bypassPermissions)` }
}

{
  const { mode, warning } = permissionModeFromFlags()
  if (warning) console.log(warning)
  if (mode) process.env.DSH_PERMISSION_MODE = mode
}

// Serve vs dsh-head dispatcher. Strip the "non-substantive" flags (the
// permission flag pair) — whatever remains is either lucky's own serve
// surface or a dsh launcher invocation.
const substantive = args.filter((a, i) => {
  if (DANGER_FLAGS.has(a)) return false
  if (a === '--permission-mode' || a.startsWith('--permission-mode=')) return false
  const prev = args[i - 1]
  if (prev === '--permission-mode') return false
  return true
})

process.title = 'Lucky'

if (substantive.length === 0 || substantive[0] === 'serve' || substantive[0] === 'web') {
  // Lucky's own surfaces. `serve` is the API head — the HTTP API plus the
  // embedded dsh web host, and the head the desktop shell spawns. `web` is the
  // web head: the same backend with the web application document mounted at
  // `/`, which announces its URL and hands it to the default browser. Default
  // with no arguments is `serve`; the explicit token stays so existing
  // launchers/scripts that spawn `lucky serve` keep working.
  const web = substantive[0] === 'web'
  initServices()
    .then(() => import('@lucky/api-server/server.js'))
    .then(({ serve }) => serve({ web, noOpen: substantive.includes('--no-open') }))
    .catch(async (e: unknown) => {
      const name = web ? 'web' : 'serve'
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
} else {
  // dsh command head — `lucky` replaces the `dsh` binary: web / plugin /
  // --profile / --patch / --dump-config, with anything after the launcher's
  // own flags handed to the booted profile's app plugins verbatim. No lucky
  // service boots here; the tree the profile composes owns the process.
  import('@lucky/boot-cli/head.js')
    .then(async ({ runHead }) => {
      await runHead(substantive)
      // Drain, then exit: a hard immediate process.exit() races pino's file
      // destination (sonic-boom's on-exit flushSync throws "not ready yet"
      // when the fd never got a tick to open). The unref'd timer guarantees
      // exit even if a service handle lingers; an emptied loop exits first.
      process.exitCode = 0
      setTimeout(() => process.exit(0), 500).unref()
      return
    })
    .catch((e: unknown) => {
      logger('head').error({ err: e }, 'head failed')
      console.error(`[lucky] head failed: ${errorMessage(e)}`)
      process.exitCode = 1
    })
}
