/** The Desktop Host lifecycle protocol — the IPC conversation between the
 *  desktop shell and the backend child it spawned.
 *
 *  The vocabulary is dsh desktop's (`apps/desktop-host/src/index.ts` and the
 *  shell's `host-process.ts`): the child reports readiness and fatal boot
 *  failures over IPC instead of being polled, teardown is a correlated
 *  shutdown → shutdown-complete exchange, and the shell locks request
 *  admission around an update install. dsh's platform-session event has no
 *  lucky counterpart and is not part of this protocol, and neither counterpart
 *  message carries one. */

/** Host → shell: the application booted and answers at `url`. */
export interface DesktopHostReady {
  readonly type: 'ready'
  readonly url: string
}

/** Host → shell: startup failed and the process is exiting. `message` is what
 *  the host chose to show; `diagnostic` is its complete inspected error, kept
 *  separately so a crash report can print it verbatim. */
export interface DesktopHostFatal {
  readonly type: 'fatal'
  readonly message: string
  readonly diagnostic?: string
}

/** Host → shell: the connected agent runtime's current state, pushed whenever
 *  it changes (initial boot, supervised restart, shutdown). */
export interface DesktopHostAgentRuntime {
  readonly type: 'agent-host'
  readonly state: {
    readonly id: string
    readonly version: string
    readonly generation: number
    readonly ready: boolean
    readonly port: number | null
    readonly authUrl: string | null
  } | null
}

/** Host → shell: teardown finished — the answer to a requested shutdown. */
export interface DesktopHostShutdownComplete {
  readonly type: 'shutdown-complete'
}

/** Shell → host: stop the process; answered with `shutdown-complete`. */
export interface DesktopHostShutdown {
  readonly type: 'shutdown'
}

/** Shell → host: inspect active work, lock request admission for an update
 *  handoff (refuse new requests and drain the admitted ones), or recover the
 *  lock. */
export interface DesktopHostUpdateTasksRequest {
  readonly type: 'update-tasks'
  readonly requestId: number
  readonly action: 'inspect' | 'lock' | 'unlock'
}

/** Host → shell: whether a running agent or job would lose work right now. */
export interface DesktopHostUpdateTasks {
  readonly type: 'update-tasks'
  readonly requestId: number
  readonly active: boolean
  readonly error?: string
}

/** Shell → host: what quitting now would interrupt. */
export interface DesktopHostQuitInspectionRequest {
  readonly type: 'quit-inspection'
  readonly requestId: number
}

/** Host → shell: active work, and whether a loaded session holds a scheduled
 *  reminder whose timer is armed in this process. */
export interface DesktopHostQuitInspection {
  readonly type: 'quit-inspection'
  readonly requestId: number
  readonly activeTasks: boolean
  readonly scheduledTasks: boolean
  readonly error?: string
}

/** Every message the host sends the shell. */
export type DesktopHostEvent =
  | DesktopHostReady
  | DesktopHostAgentRuntime
  | DesktopHostFatal
  | DesktopHostShutdownComplete
  | DesktopHostUpdateTasks
  | DesktopHostQuitInspection

/** Every message the shell sends the host. */
export type DesktopHostRequest =
  | DesktopHostShutdown
  | DesktopHostUpdateTasksRequest
  | DesktopHostQuitInspectionRequest
