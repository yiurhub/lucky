import { errorMessage } from '@lucky/util-core/errors.js'
/** deepseek-harness web host — boots the user's own dsh web profile through
 *  the official launcher path (`runProfile`, the same module the dsh CLI
 *  boots), on dsh web's default port. Lucky's composition rows ride along as a
 *  `--patch` overlay; there is no lucky profile layer on disk.
 *
 *  The profile is loaded against lucky's own package as the install anchor —
 *  dsh's own shape for an application that owns its plugin set (`apps/desktop-
 *  host` loads it the same way). The anchor is what makes the overlay's plugin
 *  packages resolve from this tree; the dsh side keeps resolving from dsh's. */
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import { initProfile, loadLayeredEnv, loadProfile, loadProfileDirectory, readProfileManifest, removeLinkProjections, resolveProfileDir, writeProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { appPackageJson } from '@lucky/util-core/app-paths.js'
import { activeProfileName } from '@lucky/home-paths'
import { PROBE_INTERVAL_MS, probeStep } from './watchdog.js'
import logger from '@lucky/util-core/logger.js'
import { bus, EVENTS } from '@lucky/events'

const log = logger('dsh')

/** Cross-build singleton bridge. The backend boots this module from src
 *  (tsx dev), while the dsh plugins import its dist copy — two module
 *  instances with separate module-level state. The booted host + readiness
 *  flag live on a Symbol.for global so both instances agree: a turn driven
 *  through the dist pipeline still sees the host the src side started (and
 *  vice versa), or every dist-side isDshHostReady() check would silently
 *  no-op the twin projection for dsh-native sessions. The supervisor state
 *  rides the same object for the same reason — a restart asked for through
 *  the dist copy must move the host the src copy booted. */
const HOST_GLOBAL = Symbol.for('lucky.dshHost')
/** dsh's own bounded process-shutdown controller, taken from runProfile. */
type DshShutdown = Awaited<ReturnType<typeof runProfile>>['shutdown']

interface DshRuntime {
  port: number
  version: string
  ctx: Context
  authUrl: string | null
  shutdown: DshShutdown
}
interface DshHostState {
  ready: boolean
  port: number | null
  version: string | null
  authUrl: string | null
  /** Bumped on every successful boot — a stable identity for one tree's
   *  lifetime, so surfaces holding a frame or a cached ctx can tell a reboot
   *  apart from the tree they loaded. */
  generation: number
}
interface DshHostGlobal {
  cachedHost?: Promise<DshRuntime>
  /** The live tree, available synchronously once the boot published it (the
   *  provider's `context()` face; the boot hook runs just after this lands). */
  runtime?: DshRuntime
  /** The tree is booted and its ctx is usable. True from the moment the tree
   *  is up, which is EARLIER than `state.ready`: the boot installs resolve the
   *  host through getDshContext() while they run. */
  up: boolean
  state: DshHostState
  /** Lucky's post-boot installs (session, providers, gateway bridge, MCP),
   *  re-run after every boot — see setDshBootHook. */
  boot?: () => Promise<void>
  /** Watchdog armed: a boot succeeded and no explicit shutdown ran since. */
  armed: boolean
  /** Consecutive failed liveness probes. */
  fails: number
  /** Consecutive failed restarts, reset by any successful boot. */
  attempts: number
  restarting?: Promise<void>
  watchdog?: NodeJS.Timeout
}
const hostGlobal = ((globalThis as Record<symbol, DshHostGlobal | undefined>)[HOST_GLOBAL] ??= {
  up: false,
  state: { ready: false, port: null, version: null, authUrl: null, generation: 0 },
  armed: false,
  fails: 0,
  attempts: 0,
})

/** TCP-connect the host's own port: the dsh web server closing is what a dead
 *  tree means for every surface, and a refused connect reports it without
 *  reading anything dsh keeps private. */
function probePort(port: number | null): Promise<boolean> {
  if (port === null) return Promise.resolve(false)
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' })
    const settle = (alive: boolean): void => {
      socket.destroy()
      resolve(alive)
    }
    socket.once('connect', () => { settle(true) })
    socket.once('error', () => { settle(false) })
    socket.setTimeout(PROBE_INTERVAL_MS / 5, () => { settle(false) })
  })
}

async function watchdogTick(): Promise<void> {
  if (!hostGlobal.armed || hostGlobal.restarting) return
  const step = probeStep(await probePort(hostGlobal.state.port), hostGlobal.fails, hostGlobal.attempts)
  hostGlobal.fails = step.fails
  if (step.action === 'restart') {
    await reboot('watchdog').catch(() => {})
  } else if (step.action === 'giveup') {
    // Stand down rather than kill lucky: the host stays down, `dsh.info`
    // reports it, and an explicit restart resets the budget.
    hostGlobal.armed = false
    log.error({ attempts: hostGlobal.attempts }, 'dsh host did not come back — watchdog standing down')
  }
}

/** Reboot the host: dispose, drop lucky's cached dsh-side state, boot again.
 *  Concurrent callers share one reboot. */
function reboot(reason: string): Promise<void> {
  hostGlobal.restarting ??= (async () => {
    try {
      log.warn({ reason }, 'restarting dsh host')
      await stopDshHost()
      const { resetDshRuntimeState } = await import('./loop.js')
      resetDshRuntimeState()
      // Re-armed before the boot so a failed boot is itself retried; a
      // successful one arms it again and clears the counter.
      hostGlobal.armed = true
      await startDshHost()
    } catch (e) {
      hostGlobal.attempts += 1
      log.error({ err: errorMessage(e), attempts: hostGlobal.attempts }, 'dsh host restart failed')
      throw e
    } finally {
      hostGlobal.restarting = undefined
    }
  })()
  return hostGlobal.restarting
}

/** Restart the dsh host on demand — the entry other plugins and the console
 *  use. Resets the retry budget first, so a host the watchdog gave up on is
 *  attempted again. */
export function restartDshHost(): Promise<void> {
  hostGlobal.attempts = 0
  return reboot('requested')
}

/** Register lucky's post-boot installs. They run after every boot, so a
 *  restarted host is as fully wired as the first one. */
export function setDshBootHook(boot: () => Promise<void>): void {
  hostGlobal.boot = boot
}

/** Lucky's own composition bundle: its patch rows (lucky-host, cc-switch,
 *  tts/stt defaults, tools, providers, …) ride dsh's profile bundle design like
 *  any other bundle, selected in the active profile's `dsh.profile.bundles`. */
const LUCKY_BUNDLE = '@lucky/dsh-bundle'

/** Select lucky's composition bundle in a profile manifest, once. */
function ensureLuckyBundle(dir: string): void {
  const manifest = readProfileManifest('lucky', dir)
  const profile = manifest.dsh?.profile ?? {}
  const bundles = profile.bundles ?? []
  if (bundles.includes(LUCKY_BUNDLE)) return
  writeProfileManifest(dir, {
    ...manifest,
    dsh: { ...manifest.dsh, profile: { ...profile, bundles: [...bundles, LUCKY_BUNDLE] } },
  })
}

/** Read the dsh version from the boot core's own manifest (dsh CLI parity:
 *  the version travels with the installed package, never a hardcoded string
 *  that rots on upgrade). Resolved through node_modules lookup so it works
 *  in both hoisted-workspace and installed layouts. */
function readDshVersion(): string {
  try {
    const manifestPath = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-base/package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** The dsh web flag family this boot passes up: only `--host`, and only when the
 *  deployment asked for one. `LUCKY_DSH_HOST` is read from the layered env so an
 *  install that serves the agents window to another machine can bind this
 *  machine's own address; dsh still refuses wildcards, and an unset variable
 *  leaves its loopback default untouched. */
function hostArg(): string[] {
  const host = (process.env.LUCKY_DSH_HOST ?? '').trim()
  const args = host === '' ? [] : ['--host', host]
  // stderr, not the logger: this runs before the profile's logging is installed
  // and a deployment debugging a bind problem needs one line it cannot miss.
  process.stderr.write(`[lucky] dsh boot args: ${JSON.stringify(args)}\n`)
  return args
}

/** Resolve the profile this host boots, using dsh's own profile forms.
 *  The desktop shell owns dsh's `desktop` profile — an application-owned
 *  directory under the shared Harness home, initialized from the official
 *  web template's bundles and loaded directly (dsh desktop's design,
 *  `apps/desktop-host`). The browser-facing web head boots dsh's ordinary
 *  `web` profile through `loadProfile`. Both live at
 *  `$DSH_HOME/profiles/<web|desktop>`. */
function resolveBootProfile(installAnchor: string): {
  name: 'desktop' | 'web'
  profile: ReturnType<typeof loadProfile>
} {
  const name = activeProfileName()
  const dir = resolveProfileDir(name)
  initProfile(dir, PROFILE_TEMPLATES.web.bundles)
  ensureLuckyBundle(dir)
  removeLinkProjections(dir)
  const profile = name === 'web'
    ? loadProfile('lucky', 'web', installAnchor)
    : loadProfileDirectory('lucky', dir, installAnchor)
  return { name, profile }
}

/** Boot the dsh host and return the listening port + version.
 *  Idempotent: returns the same Promise on repeated calls. */
export async function startDshHost(): Promise<{ port: number; version: string }> {
  // Unconditional, before the cache check: a deployment debugging a bind
  // problem needs to know whether this function ran at all, and a cached boot
  // is exactly the case where nothing below prints.
  process.stderr.write(
    `[lucky] startDshHost entered (cached=${hostGlobal.cachedHost !== undefined}, env=${process.env.LUCKY_DSH_HOST ?? '<unset>'})\n`,
  )
  if (hostGlobal.cachedHost) {
    const { port, version } = await hostGlobal.cachedHost
    return { port, version }
  }

  const bootPromise = (async () => {
    try {
      // The profile loads against lucky's own package as the install anchor,
      // dsh's shape for an application that owns its plugin set.
      const installAnchor = appPackageJson()
      const { name: profileName, profile } = resolveBootProfile(installAnchor)
      const { ctx, shutdown } = await runProfile({
        environment: loadLayeredEnv('dsh'),
        profile: profileName,
        resolvedProfile: { profile, installAnchor },
        patchFiles: [],
        // No --port: dsh web's own default (the webStartup ?? 3080 bundle
        // expression) applies — a stable port across restarts, so surfaces
        // pointing at the host (agents iframe) never chase a moving target.
        // `--host` only when the deployment named one: dsh rejects wildcard
        // binds and defaults to loopback, which is right for a desktop install
        // and unreachable for a remote shell — the operator sets it to this
        // machine's own address to serve the agents window off-box.
        args: hostArg(),
      })
      const webServer = (ctx as { webServer?: { port?: number } }).webServer ?? ctx.get('webServer')
      const port = webServer?.port ?? 0
      if (port === 0) {
        throw new Error('dsh webServer did not allocate a port')
      }

      // Process-wide taps install once, from the boot path — before any turn
      // can run, so the wire frames and the interactive answerers exist ahead
      // of the first session (and of any dsh web client). They are fiber
      // effects of THIS tree, so a reboot re-installs them on the new one.
      const { installFirehose, installAnswerers } = await import('./loop.js')
      installFirehose(ctx)
      installAnswerers(ctx)
      // The supervisor's own face to other plugins, on the tree they run in —
      // the same provide-after-boot shape agentBridge uses.
      ctx.provide('dshSupervisor', {
        restart: (): Promise<void> => restartDshHost(),
        state: (): DshHostState => getDshHostState(),
      })
      // The engine's own instructions document (AGENTS.md under DSH_HOME) —
      // the console's prompt editor reads and writes it through the seam.
      const instructionsFile = dshHomePath('AGENTS.md')
      ctx.provide('instructions', {
        read: async (): Promise<string> => {
          try {
            return await readFile(instructionsFile, 'utf8')
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
            throw e
          }
        },
        write: (text: string): Promise<void> => writeFileAtomic(instructionsFile, text, { mode: 0o644 }),
      })
      // The engine's model picker catalog (dsh's modelController) under the
      // contract's seam name.
      ctx.provide('modelCatalog', {
        catalog: () => {
          const controller = ctx.get('modelController') as { catalog?: () => Promise<unknown> } | undefined
          if (controller?.catalog === undefined) throw new Error('model catalog unavailable')
          return controller.catalog()
        },
      })
      // The engine's session-activity contributions (schedules, …) under the
      // contract's seam name.
      const waterfall = ctx as unknown as {
        waterfall<T>(event: string, payload: unknown, next: () => Promise<T>): Promise<T>
      }
      ctx.provide('sessionActivity', (session: unknown) => waterfall.waterfall(
        'workspace/session-activity',
        { sessionId: (session as { id?: unknown } | undefined)?.id },
        () => Promise.resolve([]),
      ))

      const version = readDshVersion()
      // The tokened entry URL comes from the engine's adapter plugin over the
      // generic remote-URL seam; dsh's implementation answers with its own
      // url-token design. Per boot, because a rebooted tree mints a new token.
      let authUrl: string | null = null
      try {
        const remoteUrl = ctx.get('remoteUrl') as { entryUrl?: (baseUrl?: string) => string | null } | undefined
        authUrl = remoteUrl?.entryUrl?.() ?? null
      } catch {
        authUrl = null
      }

      // Published BEFORE the boot installs run: they resolve the host through
      // getDshContext(), which awaits this slot — a slot still holding this
      // very promise would deadlock the boot against itself.
      const runtime: DshRuntime = { port, version, ctx, authUrl, shutdown }
      hostGlobal.cachedHost = Promise.resolve(runtime)
      hostGlobal.runtime = runtime
      hostGlobal.up = true

      // Lucky's post-boot installs. Awaiting them inside the boot is what
      // makes a restart a full re-boot rather than a bare tree swap.
      await hostGlobal.boot?.()

      log.info({ port, profile: 'web' }, 'dsh host ready')
      return runtime
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'dsh host boot failed')
      hostGlobal.up = false
      hostGlobal.cachedHost = undefined
      throw e
    }
  })()

  hostGlobal.cachedHost = bootPromise
  const runtime = await bootPromise
  const { port, version, authUrl } = runtime
  hostGlobal.state = { ...hostGlobal.state, ready: true, port, version, authUrl, generation: hostGlobal.state.generation + 1 }
  bus.emit(EVENTS.AGENT_RUNTIME_CHANGED)
  hostGlobal.armed = true
  hostGlobal.fails = 0
  hostGlobal.attempts = 0
  armWatchdog()
  return { port, version }
}

/** Start the liveness watchdog once. Unref'd: it never holds the process open,
 *  and lucky's own HTTP server outliving it is not this timer's business. */
function armWatchdog(): void {
  hostGlobal.watchdog ??= setInterval(() => void watchdogTick(), PROBE_INTERVAL_MS).unref()
}

/** Drop the cached tree after a stop attempt. */
function clearHostGlobal(): void {
  hostGlobal.cachedHost = undefined
  hostGlobal.runtime = undefined
  hostGlobal.up = false
  hostGlobal.state = { ...hostGlobal.state, ready: false, port: null, version: null, authUrl: null }
  bus.emit(EVENTS.AGENT_RUNTIME_CHANGED)
}

/** Stop the dsh host for an in-process reboot: dispose the cordis fiber but
 *  leave the process alive. */
export async function stopDshHost(): Promise<void> {
  // Never a supervisor target: an explicit shutdown is not a death to recover
  // from.
  hostGlobal.armed = false
  if (!hostGlobal.cachedHost) return
  try {
    const { ctx } = await hostGlobal.cachedHost
    // Dispose the cordis fiber
    await ctx.fiber.dispose()
    log.info('dsh host stopped')
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'dsh host stop failed')
  }
  clearHostGlobal()
}

/** Process-shutdown stop: use dsh's own bounded shutdown controller (5s
 *  forced exit) instead of an unbounded fiber dispose, so a wedged plugin
 *  effect can never trap the backend exit. */
export async function shutdownDshHost(): Promise<void> {
  hostGlobal.armed = false
  if (!hostGlobal.cachedHost) return
  try {
    const { shutdown } = await hostGlobal.cachedHost
    await shutdown.shutdown(0)
    log.info('dsh host stopped')
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'dsh host stop failed')
  }
  clearHostGlobal()
}

/** Get the current host state without booting (for `dsh.info`). */
export function getDshHostState(): DshHostState {
  return hostGlobal.state
}

/** Whether the embedded dsh host is up (cheap sync check for callers that must
 *  not await — e.g. the event tap on the chat hot path). True from the moment
 *  the tree boots: `state.ready` is the narrower "boot installs finished"
 *  fact, and a consumer that awaits getDshContext() under this check is
 *  exactly what keeps a reboot transparent. */
export function isDshHostReady(): boolean {
  return hostGlobal.up
}

/** Get the dsh context after boot. Throws if host not started. */
export async function getDshContext(): Promise<Context> {
  if (!hostGlobal.cachedHost) {
    throw new Error('dsh host not started — call startDshHost() first')
  }
  const { ctx } = await hostGlobal.cachedHost
  return ctx
}

/** The live tree without waiting — undefined until a boot published it. */
export function getDshContextSync(): Context | undefined {
  return hostGlobal.up ? hostGlobal.runtime?.ctx : undefined
}
