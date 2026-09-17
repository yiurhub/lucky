// IPC contract between the main process's dsh host watch and the agents window
// shell. Main polls the backend's host state and pushes the frame URL the shell
// must load — dsh's own desktop shell owns its window navigation the same way
// (the app URL is loaded once the backend reports ready, never from the page).
// Shared so main and the renderer cannot drift on the channel or the shape.

/** Main → agents shell, one message per host poll. */
export const DSH_HOST_STATE_CHANNEL = 'agents-dsh:state';

/** One boot of the embedded dsh host, as the shell must load it. */
export interface DshHostState {
  /** Boot generation (`GET /api/v1/dsh/info`) — one tree's lifetime identity,
   *  so a restart remounts the frame even when nothing else moved. */
  generation: number;
  /** Tokened root URL of that boot: dsh web authenticates the browser session
   *  through the token exchange, so a frame never loads the bare origin. */
  url: string;
}
