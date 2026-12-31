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
}
