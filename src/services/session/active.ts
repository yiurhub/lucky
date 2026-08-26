/** Active-session pointer. The CLI / TUI flips this so commands that take
 *  `-s/--session` can default to the user's current session. A simple module
 *  singleton — no need for a real pub/sub since the only writes are the
 *  CLI dispatch + the TUI session switcher. */
import { getSession } from './config.js';

let _activeId: string | null = null;

export function setActiveSession(id: string) {
  _activeId = id;
}
export function getActiveSession() {
  return _activeId ? getSession(_activeId) : null;
}
export function getActiveSessionId() {
  return _activeId;
}
