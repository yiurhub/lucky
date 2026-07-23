/** CC `createResolveOnce` verbatim port — `Claude-Code/src/hooks/toolPermission/PermissionContext.ts:75`.
 *  Atomic claim-then-resolve guard for one-shot callbacks (permission
 *  dialogs, interrupt resolvers). The first caller to `claim()` wins the
 *  race; subsequent `resolve()` or `claim()` calls no-op. Closes the
 *  window between `isResolved()` check and `resolve(value)` in async
 *  paths (re-entrant React events, classifier auto-approve, hook
 *  callbacks, CCR bridge — see `interactiveHandler.ts:138,160,184,222`).
 */
export type ResolveOnce<T> = {
  resolve(value: T): void;
  isResolved(): boolean;
  /** Atomically check-and-mark as resolved. Returns true if this caller
   *  won the race (nobody else has resolved yet), false otherwise.
   *  Use this in async callbacks BEFORE awaiting, to close the window
   *  between the `isResolved()` check and the actual `resolve()` call. */
  claim(): boolean;
};

export function createResolveOnce<T>(resolve: (value: T) => void): ResolveOnce<T> {
  let claimed = false;
  let delivered = false;
  return {
    resolve(value: T) {
      if (delivered) return;
      delivered = true;
      claimed = true;
      resolve(value);
    },
    isResolved() {
      return claimed;
    },
    claim() {
      if (claimed) return false;
      claimed = true;
      return true;
    },
  };
}
