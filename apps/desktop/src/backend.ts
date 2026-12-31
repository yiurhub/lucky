import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app } from 'electron'
import type {
  DesktopHostAgentRuntime,
  DesktopHostEvent,
  DesktopHostQuitInspection,
} from '@lucky/contracts/host.js'
import { scope } from './log.js'

/** The connected agent runtime's state as the backend pushes it. */
export type AgentHostState = NonNullable<DesktopHostAgentRuntime['state']>

let agentHostState: AgentHostState | null = null
const agentHostListeners = new Set<(state: AgentHostState | null) => void>()

/** Subscribe to agent runtime state pushes from the backend child (a spawned
 *  backend only; an adopted/external one has no channel). */
export function onAgentHostState(listener: (state: AgentHostState | null) => void): () => void {
  agentHostListeners.add(listener)
  listener(agentHostState)
  return () => { agentHostListeners.delete(listener) }
}

function publishAgentHostState(state: AgentHostState | null): void {
  agentHostState = state
  for (const listener of agentHostListeners) {
    try {
      listener(state)
    } catch {
      /* a listener must not break the message loop */
    }
  }
}

/** The backend child, shell side (dsh desktop's `host-process`): the web head
 *  is spawned with an IPC channel and speaks the lifecycle protocol in
 *  `@lucky/contracts/host.js` — readiness and fatal failures arrive as events
 *  instead of being polled, teardown is a shutdown → shutdown-complete
 *  exchange with a kill escalation, and the update handoff can lock request
 *  admission and inspect live work through the same channel.
 *
 *  An adopted backend (a `lucky serve` the user started) or an external one
 *  (`LUCKY_BACKEND_URL`) has no channel: readiness is polled over HTTP and the
 *  process is never locked or stopped — it is not ours. */

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('backend')

/** Budget for the adopt-probe. On the boot path, so it stays short — a backend
 *  that misses it is either absent or about to be spawned anyway. */
const PROBE_TIMEOUT_MS = 800

/** Readiness wait for an external backend (`LUCKY_BACKEND_URL`): it may start
 *  after the shell, and has no IPC channel we own. */
const READY_POLL_INTERVAL_MS = 300
const READY_POLL_MAX_MS = 2_000
const READY_TIMEOUT_MS = 30_000

/** Control-request deadlines — the backend answers over IPC or not at all. */
const CONTROL_UPDATE_MS = 10_000
const CONTROL_QUIT_MS = 2_000

/** Teardown escalation: ask, then SIGTERM, then SIGKILL, each bounded so a
 *  wedged backend still exits and the quit is not held open. */
const SHUTDOWN_GRACE_MS = 10_000
const SHUTDOWN_TERM_MS = 5_000
const SHUTDOWN_KILL_MS = 5_000

/** Respawn policy: this many attempts, doubling from the base, and a run this
 *  long counts as recovered (the counter resets). */
const MAX_RESPAWNS = 5
const RESPAWN_BASE_MS = 1_000
const RESPAWN_STABLE_MS = 30_000

/** The backend exited, but its teardown did not complete gracefully. The
 *  update handoff refuses installation after one — an install racing a host
 *  that may still hold its port or its writes is worse than no install. */
export class BackendHostUncleanExitError extends Error {}

/** True when something already answers the health route — a `lucky serve` the
 *  user started, or another client's backend. */
async function backendIsUp(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    return res.ok
  } catch {
    return false
  }
}

/** Wait for an external backend (`LUCKY_BACKEND_URL`) we did not spawn and
 *  have no IPC channel to: the process is not ours, so there is no event to
 *  await and the shell is not the document's gate — the app is the served
 *  document, and the boot phases settle behind it (dsh's shape). Bounded
 *  backoff keeps the probe gentle over a slow external start. */
async function waitExternalBackend(baseUrl: string): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  let delay = READY_POLL_INTERVAL_MS
  while (Date.now() < deadline) {
    if (await backendIsUp(baseUrl)) return
    await new Promise(resolve => setTimeout(resolve, delay))
    delay = Math.min(delay * 2, READY_POLL_MAX_MS)
  }
  log.warn(`backend not answering after ${READY_TIMEOUT_MS / 1000}s — starting the UI anyway`)
}

/** The backend entry by install shape: the staged runtime tree when packaged,
 *  the sibling CLI package in dev. Undefined when neither exists, so a
 *  missing CLI leaves the app backend-less instead of failing a spawn. */
function backendEntry(): { entry: string; cwd: string; nodeFlags: string[] } | undefined {
  const overlayFlag = (path: string): string[] => existsSync(path)
    ? ['--import', pathToFileURL(path).href] : []
  if (app.isPackaged) {
    // The CLI package lives in the shipped closure (scripts/prepare-package.ts),
    // so the spawn entry, the profile's heal anchor and the install closure
    // all name the same package.json.
    const dir = join(process.resourcesPath, 'backend')
    const entry = join(dir, 'node_modules', 'lucky', 'lib', 'bin.js')
    return existsSync(entry)
      ? { entry, cwd: dir, nodeFlags: overlayFlag(join(dir, 'node_modules', 'lucky', 'lib', 'agent-overlay.js')) }
      : undefined
  }
  const dir = join(app.getAppPath(), '..', 'cli')
  // A built CLI starts in a fraction of tsx's compile time. `lucky desktop`
  // launches beside a tree the user already built; the source path stays for a
  // no-build loop via LUCKY_SERVER_SRC=1 (or a tree without lib/).
  const built = join(dir, 'lib', 'bin.js')
  if (process.env.LUCKY_SERVER_SRC !== '1' && existsSync(built)) {
    return { entry: built, cwd: dir, nodeFlags: overlayFlag(join(dir, 'lib', 'agent-overlay.js')) }
  }
  const entry = join(dir, 'src', 'bin.ts')
  return existsSync(entry)
    ? { entry, cwd: dir, nodeFlags: ['--import', 'tsx', ...overlayFlag(join(dir, 'lib', 'agent-overlay.js'))] }
    : undefined
}

/** A real Node, never this Electron binary. The server's closure imports
 *  `node:zlib`'s `createZstdCompress` and `node:util`'s
 *  `getSystemErrorMessage`, which Electron 32's bundled Node 20.18 does not
 *  export — on `process.execPath` in Node mode dsh boot dies with "does not
 *  provide an export named …". A packaged build ships its own (the runtime tree
 *  `scripts/prepare-runtime.ts` stages), so the installer needs no Node on the
 *  machine; dev falls back to PATH's `node`, which the server's engines field
 *  requires anyway. `LUCKY_NODE` overrides both. */
function resolveNodeBinary(): string {
  const override = process.env.LUCKY_NODE?.trim()
  if (override) return override
  if (app.isPackaged) {
    const bundled = join(process.resourcesPath, 'runtime', 'node', process.platform === 'win32' ? 'node.exe' : 'node')
    if (existsSync(bundled)) return bundled
  }
  return 'node'
}

/** True within `milliseconds`, resolving a promise that may never settle. */
async function exitsWithin(exit: Promise<void>, milliseconds: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => { resolve(false) }, milliseconds)
    timer.unref()
  })
  try {
    return await Promise.race([exit.then(() => true), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** One record per line: a chunk boundary is a pipe buffer, not something the
 *  backend decided — a chunk holding several of its writes logged as a single
 *  entry, which left the prefix on the first line and nothing on the rest.
 *  The tail a stream ends mid-line (a stack trace's last line, a message with
 *  no newline) is flushed on exit rather than dropped. */
function lines(write: (line: string) => void): { data: (chunk: Buffer) => void; flush: () => void } {
  let carry = ''
  const emit = (line: string): void => {
    if (line.trim() !== '') write(line.trimEnd())
  }
  return {
    data: (chunk: Buffer): void => {
      const parts = (carry + chunk.toString()).split('\n')
      carry = parts.pop() ?? ''
      for (const line of parts) emit(line)
    },
    flush: (): void => {
      emit(carry)
      carry = ''
    },
  }
}

function isDesktopHostEvent(message: unknown): message is DesktopHostEvent {
  if (typeof message !== 'object' || message === null || !('type' in message)) return false
  const candidate = message as Record<string, unknown>
  switch (candidate.type) {
    case 'ready':
      return typeof candidate.url === 'string'
    case 'fatal':
      return typeof candidate.message === 'string'
        && (candidate.diagnostic === undefined || typeof candidate.diagnostic === 'string')
    case 'shutdown-complete':
      return true
    case 'agent-host':
      return candidate.state === null || typeof candidate.state === 'object'
    case 'update-tasks':
      return Number.isSafeInteger(candidate.requestId) && typeof candidate.active === 'boolean'
        && (candidate.error === undefined || typeof candidate.error === 'string')
    case 'quit-inspection':
      return Number.isSafeInteger(candidate.requestId) && typeof candidate.activeTasks === 'boolean'
        && typeof candidate.scheduledTasks === 'boolean'
        && (candidate.error === undefined || typeof candidate.error === 'string')
    default:
      return false
  }
}

/** One backend child the shell owns — spawned, supervised, and stopable. */
class BackendHost {
  private child: ChildProcess | undefined
  private stopping = false
  private shutdownCompleted = false
  private readySettled = false
  private readyResolve!: (url: string) => void
  private readyReject!: (error: Error) => void
  private readonly ready = new Promise<string>((resolve, reject) => {
    this.readyResolve = resolve
    this.readyReject = reject
  })
  private exitPromise: Promise<void> | undefined
  private nextControlId = 1
  private readonly controls = new Map<number, {
    resolve: (event: DesktopHostEvent) => void
    reject: (error: Error) => void
  }>()
  private respawns = 0
  private respawnTimer: NodeJS.Timeout | undefined
  private respawnReady: (() => void) | undefined

  constructor(private readonly plan: { entry: string; cwd: string; nodeFlags: string[] }) {}

  /** Restart hook: a supervised respawn that reports ready again. The first
   *  readiness belongs to {@link start} and does not fire it. */
  onRespawnReady(listener: () => void): void {
    this.respawnReady = listener
  }

  /**
   * Spawn and await the first readiness report; a timeout proceeds (the
   * windows open regardless — a slow backend delays them, it does not block
   * the boot).
   */
  async start(): Promise<void> {
    this.spawn()
    const settled = await Promise.race([
      this.ready.then(
        () => true,
        (error: unknown) => {
          log.warn(`backend failed to boot: ${error instanceof Error ? error.message : String(error)}`)
          return true
        },
      ),
      new Promise<false>((resolve) => {
        const timer = setTimeout(() => { resolve(false) }, READY_TIMEOUT_MS)
        timer.unref()
      }),
    ])
    if (!settled) log.warn(`backend not ready after ${READY_TIMEOUT_MS / 1000}s — starting the UI anyway`)
  }

  /**
   * Inspect active work, lock request admission for an update handoff (refuse
   * new requests, drain the admitted ones), or recover the lock.
   */
  async updateTasks(action: 'inspect' | 'lock' | 'unlock'): Promise<boolean> {
    const response = await this.control({ type: 'update-tasks', action }, CONTROL_UPDATE_MS,
      'desktop update: task inspection timed out')
    if (response.type !== 'update-tasks') {
      throw new Error('desktop update: backend answered with a different control response')
    }
    return response.active
  }

  /**
   * Ask what quitting now would interrupt.
   * @returns Active tasks and armed scheduled reminders; rejects when the
   *   backend is unavailable or misses the deadline, and the shell treats an
   *   unknown state as interruptible work.
   */
  async inspectQuit(): Promise<DesktopHostQuitInspection> {
    const response = await this.control({ type: 'quit-inspection' }, CONTROL_QUIT_MS,
      'desktop quit: inspection timed out')
    if (response.type !== 'quit-inspection') {
      throw new Error('desktop quit: backend answered with a different control response')
    }
    return response
  }

  /**
   * Request teardown and await child exit, escalating termination when needed.
   * @param requireGraceful - Reject the update handoff after forced termination
   *   or an unacknowledged shutdown; other callers do not care how it ended.
   * @throws BackendHostUncleanExitError under `requireGraceful` when exit came
   *   without the shutdown-complete acknowledgement or before the graceful
   *   deadline; a plain Error when even SIGKILL did not release the process.
   */
  async stop(requireGraceful = false): Promise<void> {
    this.stopping = true
    if (this.respawnTimer) clearTimeout(this.respawnTimer)
    this.respawnTimer = undefined
    const child = this.child
    if (child === undefined) return
    if (child.connected) {
      const asked = { type: 'shutdown' } as const
      child.send(asked, (error) => { if (error !== null) log.warn(`shutdown ask failed: ${String(error)}`) })
    }
    const exited = this.exitPromise ?? Promise.resolve()
    const graceful = await exitsWithin(exited, SHUTDOWN_GRACE_MS)
    if (!graceful) child.kill('SIGTERM')
    if (!await exitsWithin(exited, SHUTDOWN_TERM_MS)) {
      child.kill('SIGKILL')
      if (!await exitsWithin(exited, SHUTDOWN_KILL_MS)) {
        throw new Error('desktop: backend did not exit after SIGKILL')
      }
    }
    this.child = undefined
    if (requireGraceful && (!graceful || child.exitCode !== 0 || !this.shutdownCompleted)) {
      throw new BackendHostUncleanExitError(
        `backend did not complete graceful teardown (exit ${String(child.exitCode)}, `
        + `shutdown acknowledged ${String(this.shutdownCompleted)}, graceful deadline exceeded ${String(!graceful)})`,
      )
    }
  }

  private spawn(): void {
    const node = resolveNodeBinary()
    // The web head, not the API-only one: this desktop is a shell around the
    // same application, so the backend it starts is the one a browser reaches at
    // the web head's URL — one instance, one address, one set of state. It opens
    // no browser of its own (`--no-open`); the shell is the surface here. The
    // IPC stdio is the lifecycle channel.
    const spawned = spawn(node, [...this.plan.nodeFlags, this.plan.entry, 'web', '--no-open'], {
      cwd: this.plan.cwd,
      // Packaged installs carry immutable sources; the composition overlay
      // turns dsh's source watcher off from this flag instead of polling a
      // tree that cannot change. LUCKY_DESKTOP marks the desktop shell as the
      // host so its dsh host boots the desktop profile form, not the web one.
      env: {
        ...process.env,
        LUCKY_DESKTOP: '1',
        // dsh's desktop profile interpolates its telemetry rows' serviceVersion
        // from DSH_CLIENT_VERSION (dsh's own desktop shell sets it on spawn);
        // absent, those rows fail validation and every settings reconcile
        // waits on the pending analytics fiber.
        DSH_CLIENT_VERSION: process.env.DSH_CLIENT_VERSION ?? app.getVersion(),
        ...(app.isPackaged ? { LUCKY_PACKAGED: '1' } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    this.child = spawned
    // `exit` fires when the backend process itself is gone; `close` can lag
    // behind any inherited stdio handle held by a helper/MCP grandchild.
    this.exitPromise = new Promise<void>((resolve) => { spawned.once('exit', () => { resolve() }) })
    const out = lines((line) => { log.info(line) })
    const err = lines((line) => { log.warn(line) })
    spawned.stdout?.on('data', out.data)
    spawned.stderr?.on('data', err.data)
    spawned.on('message', (message: unknown) => { this.onMessage(message) })
    spawned.on('error', (e) => {
      if (this.child === spawned) this.child = undefined
      log.warn(`backend failed to start on "${node}": ${String(e)} — install Node 22+ or set LUCKY_NODE`)
      this.fail(e)
    })
    // A run that reaches this age is a working backend, so the next crash starts
    // from a fresh budget rather than a lifetime tally.
    const stable = setTimeout(() => {
      this.respawns = 0
    }, RESPAWN_STABLE_MS)
    stable.unref()
    spawned.once('close', (code) => {
      out.flush()
      err.flush()
      clearTimeout(stable)
      if (this.child === spawned) this.child = undefined
      publishAgentHostState(null)
      // An exit we caused is not a failure, and the quit path has no logger
      // left to say so: pino's transport worker is already ending, and a write
      // against it throws "the worker is ending" straight into the main process.
      if (this.stopping) return
      log.warn(`backend exited with code ${code}`)
      this.fail(new Error(`backend exited with code ${String(code)}`))
      if (this.respawns >= MAX_RESPAWNS) {
        log.error(`backend exited ${this.respawns} times without staying up — giving up`)
        return
      }
      const delay = RESPAWN_BASE_MS * 2 ** this.respawns
      this.respawns += 1
      log.warn(`respawning backend in ${delay}ms (attempt ${this.respawns}/${MAX_RESPAWNS})`)
      this.respawnTimer = setTimeout(() => { this.spawn() }, delay)
    })
    log.info(`backend spawned on ${node} pid=${spawned.pid} from ${this.plan.entry}`)
  }

  private onMessage(message: unknown): void {
    if (!isDesktopHostEvent(message)) {
      log.warn('backend sent an invalid IPC event')
      return
    }
    if (message.type === 'ready') {
      log.info(`backend ready at ${message.url}`)
      if (!this.readySettled) {
        this.readySettled = true
        this.readyResolve(message.url)
      } else {
        this.respawnReady?.()
      }
      return
    }
    if (message.type === 'fatal') {
      const diagnostic = message.diagnostic === undefined ? '' : `\n${message.diagnostic}`
      log.error(`backend fatal: ${message.message}${diagnostic}`)
      this.fail(new Error(message.message))
      return
    }
    if (message.type === 'shutdown-complete') {
      if (this.stopping) this.shutdownCompleted = true
      else log.warn('backend acknowledged an unrequested shutdown')
      return
    }
    if (message.type === 'agent-host') {
      publishAgentHostState(message.state)
      return
    }
    const request = this.controls.get(message.requestId)
    if (request === undefined) return
    this.controls.delete(message.requestId)
    if (message.error === undefined) request.resolve(message)
    else request.reject(new Error(message.error))
  }

  private async control(
    request: { readonly type: 'update-tasks'; readonly action: 'inspect' | 'lock' | 'unlock' } | { readonly type: 'quit-inspection' },
    deadlineMs: number,
    deadlineMessage: string,
  ): Promise<DesktopHostEvent> {
    const child = this.child
    if (child === undefined || !child.connected || this.stopping) {
      throw new Error(`${request.type === 'update-tasks' ? 'desktop update' : 'desktop quit'}: backend is unavailable`)
    }
    const requestId = this.nextControlId++
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<DesktopHostEvent>((resolve, reject) => {
        this.controls.set(requestId, { resolve, reject })
        timer = setTimeout(() => { reject(new Error(deadlineMessage)) }, deadlineMs)
        child.send({ ...request, requestId }, (error) => { if (error !== null) reject(error) })
      })
    } finally {
      clearTimeout(timer)
      this.controls.delete(requestId)
    }
  }

  /** Settle the pending readiness and controls after a failure; a later
   *  respawn reports its own readiness in the log only. */
  private fail(error: Error): void {
    if (!this.readySettled) {
      this.readySettled = true
      this.readyReject(error)
    }
    for (const request of this.controls.values()) request.reject(error)
    this.controls.clear()
  }
}

let host: BackendHost | undefined

/** The backend child this shell owns, when it spawned one; undefined while an
 *  adopted or external backend serves the address. */
export function backendHost(): BackendHost | undefined {
  return host
}

/** Bring the backend up unless one is already serving `baseUrl`, then wait
 *  until it is ready (IPC for a spawned child; an external backend has no
 *  channel and is waited for over HTTP). An adopted backend is never ours to
 *  kill, so `stopBundledBackend` only ever sees what we spawned.
 *  `LUCKY_BACKEND_URL` means the user runs the backend themselves — no probe,
 *  no spawn, no supervision. */
export async function startBundledBackend(baseUrl: string): Promise<void> {
  if (process.env.LUCKY_BACKEND_URL) {
    log.info('LUCKY_BACKEND_URL set — running against an external backend')
    await waitExternalBackend(baseUrl)
    return
  }
  if (await backendIsUp(baseUrl)) {
    // The probe just answered, so an adopted backend needs no second wait.
    log.info(`backend already serving ${baseUrl} — adopting it`)
    return
  }
  const plan = backendEntry()
  if (!plan) {
    log.warn('no backend entry found — the app will start without one')
    return
  }
  host = new BackendHost(plan)
  await host.start()
}

/**
 * Stop the backend this shell spawned; a no-op for an adopted or external one.
 * @param requireGraceful - Reject after a forced termination or an
 *   unacknowledged shutdown instead of reporting a clean stop (the update
 *   handoff refuses installation on it).
 */
export async function stopBundledBackend(requireGraceful = false): Promise<void> {
  const ending = host
  if (ending === undefined) return
  host = undefined
  await ending.stop(requireGraceful)
}
