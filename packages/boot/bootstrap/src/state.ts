import { errorMessage } from '@lucky/util-core/errors.js'
/** Boot state machine — observable progress for `initCoreServices`. The
 *  `lucky init` / `initAndWait` paths await `awaitAllPhases()` on it, and
 *  setup() drives each phase through register/mark. Hermes parity: nothing
 *  renders this at boot — phases settle silently in the background; only the
 *  `lucky init` wizard blocks on them. */
import logger from '@lucky/util-core/logger.js'

const log = logger('boot')

export type PhaseStatus = 'pending' | 'running' | 'ready' | 'failed'
export type BootStatus = 'pending' | 'running' | 'ready' | 'failed'

export interface PhaseRecord {
  name: string
  status: PhaseStatus
  detail?: string
  startedAt?: number
  finishedAt?: number
  error?: string
}

export interface BootState {
  status: BootStatus
  startedAt?: number
  finishedAt?: number
  phases: Record<string, PhaseRecord>
  /** Free-form message (`"No LLM provider configured"`) so the boot screen
   *  can show a one-line fix hint without a separate error path. */
  message?: string
}

const _state: BootState = { status: 'pending', phases: {} }
const _listeners = new Set<(s: BootState) => void>()

export function getBootState(): BootState {
  return _state
}

/** Subscribe to every state mutation. The boot screen renders on every
 *  notification. Return value is the unsubscribe function. */
export function onBootState(fn: (s: BootState) => void): () => void {
  _listeners.add(fn)
  fn(_state)
  return () => _listeners.delete(fn)
}

function notify(): void {
  for (const fn of _listeners) {
    try {
      fn(_state)
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'boot state listener threw')
    }
  }
}

export function markBootRunning(): void {
  if (_state.status === 'running') return
  _state.status = 'running'
  _state.startedAt = Date.now()
  notify()
}

export function markBootReady(): void {
  if (_state.status === 'ready') return
  _state.status = 'ready'
  _state.finishedAt = Date.now()
  notify()
}

export function markBootFailed(message: string): void {
  _state.status = 'failed'
  _state.message = message
  _state.finishedAt = Date.now()
  notify()
}

/** Register a phase before its work runs. The boot screen renders the
 *  full tree on the first frame, so registration must happen synchronously
 *  (before the first `await`). */
export function registerPhase(name: string, detail?: string): void {
  _state.phases[name] = { name, status: 'pending', ...(detail ? { detail } : {}) }
  notify()
}

export function markPhaseRunning(name: string): void {
  if (!Object.hasOwn(_state.phases, name)) return
  const p = _state.phases[name]
  p.status = 'running'
  p.startedAt = Date.now()
  notify()
}

export function markPhaseReady(name: string): void {
  if (!Object.hasOwn(_state.phases, name)) return
  const p = _state.phases[name]
  p.status = 'ready'
  p.finishedAt = Date.now()
  notify()
}

export function markPhaseFailed(name: string, error: string): void {
  if (!Object.hasOwn(_state.phases, name)) return
  const p = _state.phases[name]
  p.status = 'failed'
  p.error = error
  p.finishedAt = Date.now()
  notify()
}

/** Idempotency latch — same role as the old `coreInitialised` flag, but
 *  exposed via the state machine so the boot screen knows whether the
 *  process is mid-init or already warm. */
let _coreLatch = false
export function tryClaimCore(): boolean {
  if (_coreLatch) return false
  _coreLatch = true
  return true
}
export function isCoreInitialised(): boolean {
  return _coreLatch
}

/** Block until all registered phases are `ready` or `failed`. Used by the
 *  `lucky init` CLI to wait for the warm-up before exiting 0. Resolves from
 *  the state notification, with the timeout as the only deadline. */
export function awaitAllPhases(timeoutMs = 60_000): Promise<void> {
  const settled = (): boolean => {
    const ps = Object.values(_state.phases)
    return ps.length === 0 || ps.every(p => p.status === 'ready' || p.status === 'failed')
  }
  if (settled()) return Promise.resolve()
  return new Promise((resolve) => {
    const listener = (): void => {
      if (!settled()) return
      clearTimeout(timer)
      _listeners.delete(listener)
      resolve()
    }
    _listeners.add(listener)
    const timer = setTimeout(() => {
      _listeners.delete(listener)
      resolve()
    }, timeoutMs)
  })
}
