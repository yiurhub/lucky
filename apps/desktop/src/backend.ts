import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('backend')

let child: ChildProcess | undefined
/** Set while the app is tearing down — an exit then is expected, not a crash. */
let stopping = false
/** Consecutive respawns since the backend last stayed up; capped so a backend
 *  that cannot start does not spawn forever. */
let respawns = 0
let respawnTimer: NodeJS.Timeout | undefined

/** Budget for the adopt-probe. On the boot path, so it stays short — a backend
 *  that misses it is either absent or about to be spawned anyway. */
const PROBE_TIMEOUT_MS = 800

/** Readiness poll while the backend binds and boots. */
const READY_POLL_INTERVAL_MS = 300
const READY_TIMEOUT_MS = 30_000
/** How long the shutdown ask may take, and how long its answer may take —
 *  both bounded so a wedged backend still gets killed instead of holding the
 *  quit open. */
const SHUTDOWN_ASK_MS = 1_500
const SHUTDOWN_WAIT_MS = 3_000

/** Respawn policy: this many attempts, doubling from the base, and a run this
 *  long counts as recovered (the counter resets). */
const MAX_RESPAWNS = 5
const RESPAWN_BASE_MS = 1_000
const RESPAWN_STABLE_MS = 30_000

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

/** True once the backend answers `ok` AND reports its agent ready. `/health`
 *  replies as soon as the port binds, which `serve` does before the boot
 *  phases settle — so liveness alone opens the windows onto a backend whose
 *  session fold does not exist yet, and the panels that mount with them read
 *  404s, 503s and refused connections. The renderer's own health dot draws the
 *  same line: `agent: 'ready'` is what it calls live. */
async function backendIsReady(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    if (!res.ok) return false
    return ((await res.json()) as { agent?: unknown }).agent === 'ready'
  } catch {
    return false
  }
}

/** The backend entry by install shape: the staged runtime tree when packaged,
 *  the sibling server package in dev. Undefined when neither exists, so a
 *  missing server leaves the app backend-less instead of failing a spawn. */
function backendEntry(): { entry: string; cwd: string; nodeFlags: string[] } | undefined {
  if (app.isPackaged) {
    // The app package lives in the shipped closure (scripts/prepare-package.ts),
    // so the spawn entry, the profile's heal anchor and the plugins' bare
    // `lucky/dist/*` import all name the same package.json.
    const dir = join(process.resourcesPath, 'backend')
    const entry = join(dir, 'node_modules', 'lucky', 'dist', 'index.js')
    return existsSync(entry) ? { entry, cwd: dir, nodeFlags: [] } : undefined
  }
  const dir = join(app.getAppPath(), '..', 'server')
  const entry = join(dir, 'src', 'index.ts')
  return existsSync(entry) ? { entry, cwd: dir, nodeFlags: ['--import', 'tsx'] } : undefined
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

/** Bring the backend up unless one is already serving `baseUrl`. The bundled
 *  copy runs on the resolved Node; dev runs the server package through tsx on
 *  the same binary. An adopted backend is never ours to kill, so
 *  `stopBundledBackend` only ever sees what we spawned. `LUCKY_BACKEND_URL`
 *  means the user runs the backend themselves — no probe, no spawn, no
 *  supervision. A spawned backend that dies is respawned (bounded), so a dead
 *  backend — including one dsh's fail-loud took down — is not the end of the
 *  session.
 *
 *  The head it spawns is the web one: the desktop is a shell around that same
 *  application, so there is one instance and one address — a browser tab at the
 *  web head's URL is the very backend these windows talk to. */
export async function startBundledBackend(baseUrl: string): Promise<void> {
  stopping = false
  respawns = 0
  if (process.env.LUCKY_BACKEND_URL) {
    log.info('LUCKY_BACKEND_URL set — running against an external backend')
    return
  }
  if (await backendIsUp(baseUrl)) {
    log.info(`backend already serving ${baseUrl} — adopting it`)
    return
  }
  const plan = backendEntry()
  if (!plan) {
    log.warn('no backend entry found — the app will start without one')
    return
  }
  spawnBackend(plan)
}

/** Spawn the backend and wire its supervision. */
function spawnBackend(plan: { entry: string; cwd: string; nodeFlags: string[] }): void {
  const node = resolveNodeBinary()
  // The web head, not the API-only one: this desktop is a shell around the
  // same application, so the backend it starts is the one a browser reaches at
  // the web head's URL — one instance, one address, one set of state. It opens
  // no browser of its own (`--no-open`); the shell is the surface here.
  const spawned = spawn(node, [...plan.nodeFlags, plan.entry, 'web', '--no-open'], {
    cwd: plan.cwd,
    env: process.env,
    // The backend's own output is the only account of why it dies, and a
    // packaged app has no console to print it on — pipe it into this log.
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child = spawned
  // One record per line: a chunk boundary is a pipe buffer, not something the
  // backend decided — a chunk holding several of its writes logged as a single
  // entry, which left the prefix on the first line and nothing on the rest.
  // The tail a stream ends mid-line (a stack trace's last line, a message with
  // no newline) is flushed on exit rather than dropped.
  const lines = (write: (line: string) => void): { data: (chunk: Buffer) => void; flush: () => void } => {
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
  const out = lines((line) => { log.info(line) })
  const err = lines((line) => { log.warn(line) })
  spawned.stdout.on('data', out.data)
  spawned.stderr.on('data', err.data)
  spawned.on('error', (e) => {
    child = undefined
    log.warn(`backend failed to start on "${node}": ${String(e)} — install Node 22+ or set LUCKY_NODE`)
  })
  // A run that reaches this age is a working backend, so the next crash starts
  // from a fresh budget rather than a lifetime tally.
  const stable = setTimeout(() => {
    respawns = 0
  }, RESPAWN_STABLE_MS)
  stable.unref()
  spawned.on('exit', (code) => {
    out.flush()
    err.flush()
    clearTimeout(stable)
    if (child === spawned) child = undefined
    // An exit we caused is not a failure, and the quit path has no logger
    // left to say so: pino's transport worker is already ending, and a write
    // against it throws "the worker is ending" straight into the main process.
    if (stopping) return
    log.warn(`backend exited with code ${code}`)
    if (respawns >= MAX_RESPAWNS) {
      log.error(`backend exited ${respawns} times without staying up — giving up`)
      return
    }
    const delay = RESPAWN_BASE_MS * 2 ** respawns
    respawns += 1
    log.warn(`respawning backend in ${delay}ms (attempt ${respawns}/${MAX_RESPAWNS})`)
    respawnTimer = setTimeout(() => { spawnBackend(plan) }, delay)
  })
  log.info(`backend spawned on ${node} pid=${spawned.pid} from ${plan.entry}`)
}

export async function stopBundledBackend(baseUrl: string): Promise<void> {
  stopping = true
  if (respawnTimer) clearTimeout(respawnTimer)
  respawnTimer = undefined
  const ending = child
  if (!ending) return
  child = undefined
  // Ask it to shut down before killing it. On Windows `child.kill()` is an
  // immediate TerminateProcess — the process never runs a handler — so its
  // embedded dsh host is left bound, and the NEXT launch fails its dsh phase
  // on EADDRINUSE and exits 1 (`no degraded mode`), which reads as "the
  // desktop won't start". The route runs the same shutdown a SIGTERM would.
  try {
    await fetch(`${baseUrl}/shutdown`, { method: 'POST', signal: AbortSignal.timeout(SHUTDOWN_ASK_MS) })
  } catch {
    /* already gone, or an older backend without the route — kill it below */
  }
  const exited = await Promise.race([
    new Promise<boolean>((resolve) => { ending.once('exit', () => { resolve(true) }) }),
    new Promise<boolean>((resolve) => { setTimeout(() => { resolve(false) }, SHUTDOWN_WAIT_MS) }),
  ])
  if (!exited) {
    // Nothing this child does on its way out is ours to report — detaching
    // first keeps the kill from racing the logger's own teardown (see the
    // exit handler).
    ending.removeAllListeners()
    ending.kill()
  }
}

/** Poll until the backend is ready — bound, and past the phases whose absence
 *  the windows' first reads would report as errors. Bounded: a backend that
 *  never gets there delays the first window rather than hanging the boot. */
export async function waitForBackend(baseUrl: string): Promise<boolean> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (await backendIsReady(baseUrl)) return true
    await new Promise(resolve => setTimeout(resolve, READY_POLL_INTERVAL_MS))
  }
  log.warn(`backend not ready after ${READY_TIMEOUT_MS / 1000}s — starting the UI anyway`)
  return false
}
