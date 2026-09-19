// Contracts between the main process's dsh host watch and the agents window.
//
// The agents window is Lucky's own document — the shared standard titlebar —
// with the dsh web app below it in a child `WebContentsView`. dsh's own desktop
// shell does not draw window chrome at all (it keeps the OS frame), so there is
// nothing for the embedded app to give up; what it does own is its own document,
// which is why the app is a real webContents here rather than a frame inside the
// shell.
//
// Shared so main and the renderer cannot drift on a channel name or a shape.

/** Main → agents shell, one message per host poll. */
export const DSH_HOST_STATE_CHANNEL = 'agents-dsh:state'

/** Agents shell → main, once and then on every titlebar resize. The titlebar's
 *  height is padding-driven (`.ui-titlebar`), so the shell measures it and main
 *  positions the app view beneath it — one source of truth, no mirrored
 *  constant that drifts from the stylesheet. */
export const AGENTS_TITLEBAR_CHANNEL = 'agents-dsh:titlebar-height'

/** One boot of the embedded dsh host, as the shell must show it. */
export interface DshHostState {
  /** Boot generation (`GET /api/v1/dsh/info`) — one tree's lifetime identity,
   *  so a restart is observable even when nothing else moved. */
  generation: number
  /** Tokened root URL of that boot: dsh web authenticates the browser session
   *  through the token exchange, so the view never loads the bare origin. */
  url: string
}
