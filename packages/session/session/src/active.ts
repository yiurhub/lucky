/** Active-session pointer. The session routes flip this so a route that takes
 *  an optional session id can default to the one the user was last on. A
 *  simple module singleton — no need for a real pub/sub with one writer. */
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
