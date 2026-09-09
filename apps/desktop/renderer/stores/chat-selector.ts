// Chat-slice selector access. Context subscription is all-or-nothing — any
// consumer of ChatCtx re-renders on every streamed token. Components that
// only need a stable flag (or read state at click time) go through this
// module instead: the provider publishes each committed state, and
// useChatSelector re-renders the subscriber only when the selected value
// itself changes.
import { useSyncExternalStore } from 'react';
import { initialChat, type ChatState } from './chat-store';

let current: ChatState = initialChat;
const listeners = new Set<() => void>();

/** Called by the StoresProvider after every commit that changed the chat
 *  state — advances the mirrored snapshot and notifies selector subscribers. */
export function publishChatState(state: ChatState): void {
  if (state === current) return;
  current = state;
  listeners.forEach((l) => l());
}

/** Latest committed chat state for event-time (onClick / callback) reads
 *  that must not subscribe the component to the stream. */
export function getChatSnapshot(): ChatState {
  return current;
}

/** Subscribe to one derived value — primitive selections re-render only on
 *  an actual value change, not on every token. */
export function useChatSelector<T>(select: (s: ChatState) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => select(current)
  );
}
