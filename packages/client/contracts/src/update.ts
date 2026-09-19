/** The desktop update state the main process owns and every window renders.
 *
 *  The vocabulary is dsh desktop's (`apps/desktop/src/ipc.ts`): a phase machine
 *  rather than a boolean, the failed operation named separately from the phase
 *  so a recovered download does not erase a failed check, and diagnostics split
 *  into a user-facing message and main-owned technical details. */

/** Why installation preparation could not proceed. */
export type DesktopUpdatePreparationFailureKind = 'stop-failed' | 'tasks-changed' | 'tasks-unavailable'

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
  readonly message?: string
  /** Main-owned diagnostics without subprocess output or credentials. */
  readonly technicalDetails?: string
  readonly percent?: number
  readonly failedOperation?: 'check' | 'download' | 'install'
  /** Main-owned preparation cause; the UI selects its own wording. */
  readonly preparationFailure?: DesktopUpdatePreparationFailureKind
}
