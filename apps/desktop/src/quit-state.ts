/** Quit decisions shared by the shell and the update coordinator. The
 *  installer and an OS session end own the quit; both bypass the Host-task
 *  confirmation the way dsh's force paths do. */

let installerOwnsQuit = false
let sessionEnding = false

/** Hand the quit to the platform installer (no confirmation, no handoff). */
export function setInstallerOwnsQuit(value: boolean): void {
  installerOwnsQuit = value
}

export function isInstallerOwnsQuit(): boolean {
  return installerOwnsQuit
}

/** Mark an OS-initiated session end (shutdown/restart); it cannot be cancelled. */
export function markSessionEnding(): void {
  sessionEnding = true
}

export function isSessionEnding(): boolean {
  return sessionEnding
}
