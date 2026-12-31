/** The desktop update state the main process owns and every window renders.
 *
 *  The vocabulary is dsh desktop's (`apps/desktop/src/ipc.ts`): a phase machine
 *  rather than a boolean, the failed operation named separately from the phase
 *  so a recovered download does not erase a failed check, and diagnostics split
 *  into a user-facing message and main-owned technical details. */

/** Why installation preparation could not proceed. */
export type DesktopUpdatePreparationFailureKind = 'stop-failed' | 'tasks-changed' | 'tasks-unavailable'

/** The operator channels an installation can follow. */
export type DesktopUpdateChannel = 'nightly' | 'stable'

/** Where the Desktop application fetches releases from. */
export type DesktopUpdateSource = 'default' | 'github'

/** One agent implementation layer's update state, reported beside the desktop release. */
export type DesktopAgentUpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'installing' | 'error'

export interface DesktopAgentUpdateState {
  /** Agent implementation id (`dsh`). */
  readonly id?: string
  /** Installed agent layer version. */
  readonly version?: string
  /** Newer agent layer version offered by the provider. */
  readonly availableVersion?: string
  readonly updatable?: boolean
  readonly phase: DesktopAgentUpdatePhase
  readonly message?: string
  /** Staging progress (0-100) while `phase === 'downloading'`. */
  readonly percent?: number
  /** Operation that failed while `phase === 'error'`. */
  readonly failedOperation?: 'check' | 'download' | 'install'
}

/** Bus event the backend emits while staging an agent layer; the `/ws` bridge
 *  forwards it as `agentUpdate.progress` to every client. */
export const AGENT_UPDATE_PROGRESS_EVENT = 'agentUpdate:progress'

/** Progress payload of {@link AGENT_UPDATE_PROGRESS_EVENT}. */
export interface DesktopAgentUpdateProgress {
  readonly id: string
  readonly version: string
  readonly percent: number
  readonly done?: number
  readonly total?: number
}

/** Desktop release update state rendered by desktop-owned UI. */
export interface DesktopUpdateState {
  readonly phase:
    | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'verifying'
    | 'installing'
    | 'ready'
    | 'error'
  readonly version?: string
  /** Feed the coordinator follows. */
  readonly channel?: DesktopUpdateChannel
  /** Whether this installation carries a packaged update feed. */
  readonly available?: boolean
  readonly message?: string
  /** Main-owned diagnostics without subprocess output or credentials. */
  readonly technicalDetails?: string
  readonly percent?: number
  readonly failedOperation?: 'check' | 'download' | 'install' | 'configuration'
  /** Current filesystem failure, independent of previous cache cleanup attempts. */
  readonly downloadFailure?: 'space' | 'permission' | 'busy'
  /** Main-owned preparation cause; the UI selects its own wording. */
  readonly preparationFailure?: DesktopUpdatePreparationFailureKind
  /** The configured agent implementation layer's own update state. */
  readonly agent?: DesktopAgentUpdateState
}
