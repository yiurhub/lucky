/** Agent-layer update orchestration: dsh coordinator semantics (guarded,
 *  coalesced transitions that never clobber an active transfer) and the merge
 *  into the Desktop update snapshot. Electron-free so the shell supplies the
 *  RPC transport and progress watcher. */

import type {
  DesktopAgentUpdateState,
  DesktopUpdateChannel,
  DesktopUpdateState,
} from '@lucky/contracts/update.js'
import { errorMessage } from '@lucky/util-core/errors.js'

export interface AgentUpdateCheckReply {
  readonly id: string
  readonly currentVersion: string
  readonly availableVersion?: string
  readonly updatable?: boolean
  readonly message?: string
}

export interface AgentUpdatePrepareReply {
  readonly id: string
  readonly version: string
  readonly ready: boolean
  readonly message?: string
}

export interface AgentUpdateApplyReply {
  readonly id: string
  readonly version: string
  readonly applied: boolean
  readonly restartRequired?: boolean
  readonly message?: string
}

export interface AgentApplyOutcome {
  readonly applied: boolean
  readonly message?: string
}

/** Everything the controller needs from the shell: the backend RPCs and a push
 *  subscription for prepare progress (not polling). */
export interface AgentUpdateTransport {
  check(channel: DesktopUpdateChannel): Promise<AgentUpdateCheckReply>
  prepare(version: string): Promise<AgentUpdatePrepareReply>
  apply(version: string): Promise<AgentUpdateApplyReply>
  watchProgress?(version: string, onPercent: (percent: number) => void): () => void
}

type ActiveCheck = { readonly revision: number; manual: boolean; promise: Promise<void> }
type ActivePrepare = { readonly revision: number; promise: Promise<void> }
type ActiveApply = { readonly revision: number; promise: Promise<AgentApplyOutcome> }

export class AgentUpdateController {
  private current: DesktopAgentUpdateState = { phase: 'idle' }
  private revision = 0
  private checkOperation: ActiveCheck | undefined
  private prepareOperation: ActivePrepare | undefined
  private applyOperation: ActiveApply | undefined
  private stopProgress: (() => void) | undefined

  constructor(
    private readonly transport: AgentUpdateTransport,
    private readonly publish: () => void,
  ) {}

  /** Latest agent-layer state. */
  get state(): DesktopAgentUpdateState { return this.current }

  /** True while a transfer or a staged layer owns the state: checks and
   *  channel changes leave it untouched until it is installed. */
  get transferActive(): boolean {
    return this.current.phase === 'downloading' || this.current.phase === 'ready' || this.current.phase === 'installing'
      || this.prepareOperation !== undefined || this.applyOperation !== undefined
  }

  /** Drop every operation reference and reset to idle (startup/disposal). */
  reset(): void {
    this.revision += 1
    this.stopProgress?.()
    this.stopProgress = undefined
    this.checkOperation = undefined
    this.prepareOperation = undefined
    this.applyOperation = undefined
    this.current = { phase: 'idle' }
  }

  /**
   * Discover the newer agent layer. Concurrent callers join the in-flight request;
   * a transfer or staged layer is never overwritten, and an automatic failure
   * leaves an offered version intact.
   */
  async check(manual: boolean, channel: DesktopUpdateChannel): Promise<void> {
    const existing = this.checkOperation
    if (existing !== undefined && existing.revision === this.revision) {
      if (manual) existing.manual = true
      await existing.promise
      return
    }
    if (this.transferActive) return
    if (!manual && this.current.phase === 'error' && this.current.failedOperation !== undefined && this.current.failedOperation !== 'check') return
    const revision = this.revision
    const previous = this.current
    const operation: ActiveCheck = { revision, manual, promise: Promise.resolve() }
    if (manual) {
      const { failedOperation: _failedOperation, message: _message, ...rest } = previous
      this.current = { ...rest, phase: 'checking' }
      this.publish()
    }
    operation.promise = (async () => {
      try {
        const result = await this.transport.check(channel)
        if (revision !== this.revision || this.transferActive) return
        this.current = {
          id: result.id,
          version: result.currentVersion,
          ...(result.availableVersion === undefined ? {} : { availableVersion: result.availableVersion }),
          ...(result.updatable === undefined ? {} : { updatable: result.updatable }),
          phase: result.availableVersion === undefined ? 'idle' : 'available',
          ...(result.message === undefined ? {} : { message: result.message }),
        }
      } catch (error) {
        if (revision !== this.revision || this.transferActive) return
        if (operation.manual) {
          this.current = { ...previous, phase: 'error', failedOperation: 'check', message: errorMessage(error) }
        } else if (previous.phase === 'idle' || previous.phase === 'checking') {
          this.current = { ...previous, phase: 'idle', message: errorMessage(error) }
        }
      } finally {
        if (revision === this.revision) this.publish()
        if (this.checkOperation?.promise === operation.promise) this.checkOperation = undefined
      }
    })()
    this.checkOperation = operation
    await operation.promise
  }

  /** Stage the offered version. One prepare runs at a time; progress arrives
   *  through the transport's push subscription. */
  async prepare(version: string): Promise<void> {
    const existing = this.prepareOperation
    if (existing !== undefined && existing.revision === this.revision) {
      await existing.promise
      return
    }
    if (this.applyOperation !== undefined || this.current.phase === 'installing') {
      throw new Error('agent update: installation is in progress')
    }
    const retryable = this.current.phase === 'error' && this.current.failedOperation === 'download'
    if ((this.current.phase !== 'available' && !retryable) || this.current.availableVersion !== version) {
      throw new Error('agent update: download confirmation is stale')
    }
    this.revision += 1
    const revision = this.revision
    const operation: ActivePrepare = { revision, promise: Promise.resolve() }
    this.stopProgress?.()
    this.stopProgress = this.transport.watchProgress?.(version, (percent) => {
      if (revision !== this.revision || this.current.phase !== 'downloading') return
      const clamped = Math.max(0, Math.min(100, percent))
      if (clamped === this.current.percent) return
      this.current = { ...this.current, percent: clamped }
      this.publish()
    })
    this.current = {
      ...this.current,
      phase: 'downloading',
      availableVersion: version,
      percent: 0,
      message: undefined,
      failedOperation: undefined,
    }
    this.publish()
    operation.promise = (async () => {
      try {
        const result = await this.transport.prepare(version)
        if (revision !== this.revision) return
        if (result.ready) {
          this.current = {
            ...this.current,
            id: result.id,
            phase: 'ready',
            percent: undefined,
            message: result.message,
            failedOperation: undefined,
          }
        } else {
          this.current = {
            ...this.current,
            id: result.id,
            phase: 'error',
            percent: undefined,
            failedOperation: 'download',
            message: result.message ?? 'agent update could not be prepared',
          }
        }
      } catch (error) {
        if (revision !== this.revision) return
        this.current = {
          ...this.current,
          phase: 'error',
          percent: undefined,
          failedOperation: 'download',
          message: errorMessage(error),
        }
      } finally {
        this.stopProgress?.()
        this.stopProgress = undefined
        if (revision === this.revision) this.publish()
        if (this.prepareOperation?.promise === operation.promise) this.prepareOperation = undefined
      }
    })()
    this.prepareOperation = operation
    await operation.promise
  }

  /** Activate the staged version; the shell relaunches into it. */
  async apply(version: string): Promise<AgentApplyOutcome> {
    const existing = this.applyOperation
    if (existing !== undefined && existing.revision === this.revision) return existing.promise
    const installable = this.current.phase === 'ready'
      || (this.current.phase === 'error' && this.current.failedOperation === 'install')
    if (!installable || this.current.availableVersion !== version) {
      throw new Error('agent update: confirmed target is not ready')
    }
    if (this.prepareOperation !== undefined || this.current.phase === 'downloading') {
      throw new Error('agent update: preparation is still running')
    }
    this.revision += 1
    const revision = this.revision
    const operation: ActiveApply = { revision, promise: Promise.resolve({ applied: false }) }
    this.current = { ...this.current, phase: 'installing', message: undefined, failedOperation: undefined }
    this.publish()
    operation.promise = (async (): Promise<AgentApplyOutcome> => {
      try {
        const result = await this.transport.apply(version)
        if (revision !== this.revision) return { applied: false }
        if (!result.applied) {
          const message = result.message ?? 'agent update could not be applied'
          this.current = { ...this.current, phase: 'error', failedOperation: 'install', message }
          this.publish()
          return { applied: false, message }
        }
        return { applied: true, ...(result.message === undefined ? {} : { message: result.message }) }
      } catch (error) {
        if (revision !== this.revision) return { applied: false }
        const message = errorMessage(error)
        this.current = { ...this.current, phase: 'error', failedOperation: 'install', message }
        this.publish()
        return { applied: false, message }
      } finally {
        if (this.applyOperation?.promise === operation.promise) this.applyOperation = undefined
      }
    })()
    this.applyOperation = operation
    return operation.promise
  }

  /** A combined install did not hand off to a quit/relaunch: the applied layer
   *  is merely staged for the next start, so offer installation again. */
  restoreReady(): void {
    if (this.current.phase !== 'installing') return
    this.revision += 1
    this.current = { ...this.current, phase: 'ready', message: undefined, failedOperation: undefined }
    this.publish()
  }
}

/** Merge the desktop release state and the agent layer into the one state the
 *  console renders: lucky's own phases win while busy; otherwise an agent
 *  transfer, offer, or failure drives the visible phase. */
export function mergeDesktopUpdateState(
  lucky: DesktopUpdateState,
  agent: DesktopAgentUpdateState,
  extras: { readonly channel: DesktopUpdateChannel; readonly available: boolean },
): DesktopUpdateState {
  const base: DesktopUpdateState = { ...lucky, channel: extras.channel, available: extras.available, agent }
  if (lucky.phase === 'checking' || lucky.phase === 'downloading' || lucky.phase === 'verifying' || lucky.phase === 'installing') {
    return base
  }
  const driven = (fields: Partial<DesktopUpdateState> & { readonly phase: DesktopUpdateState['phase'] }): DesktopUpdateState => ({
    channel: extras.channel,
    available: extras.available,
    agent,
    ...fields,
  })
  if (agent.phase === 'installing') {
    return driven({
      phase: 'installing',
      ...(agent.availableVersion === undefined ? {} : { version: agent.availableVersion }),
    })
  }
  if (agent.phase === 'downloading') {
    const version = lucky.phase === 'available' || lucky.phase === 'ready'
      ? lucky.version
      : agent.availableVersion ?? lucky.version
    const percent = lucky.percent ?? agent.percent
    return driven({
      phase: 'downloading',
      ...(version === undefined ? {} : { version }),
      ...(percent === undefined ? {} : { percent }),
      ...(agent.message === undefined ? {} : { message: agent.message }),
    })
  }
  if (lucky.phase === 'available') return { ...base, phase: 'available' }
  if (lucky.phase === 'ready') return { ...base, phase: 'ready' }
  if (lucky.phase === 'error' && agent.phase !== 'available' && agent.phase !== 'ready') return base
  switch (agent.phase) {
    case 'available':
      return driven({
        phase: 'available',
        ...(agent.availableVersion === undefined ? {} : { version: agent.availableVersion }),
      })
    case 'ready':
      return driven({
        phase: 'ready',
        ...(agent.availableVersion === undefined ? {} : { version: agent.availableVersion }),
      })
    case 'checking':
      return driven({
        phase: 'checking',
        ...(agent.availableVersion === undefined ? {} : { version: agent.availableVersion }),
        ...(agent.message === undefined ? {} : { message: agent.message }),
      })
    case 'error':
      return driven({
        phase: 'error',
        ...(agent.failedOperation === undefined ? {} : { failedOperation: agent.failedOperation }),
        ...(agent.message === undefined ? {} : { message: agent.message }),
        ...(agent.availableVersion === undefined ? {} : { version: agent.availableVersion }),
      })
    default:
      return base
  }
}
