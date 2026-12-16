/** AbortSignal helpers — the route layer receives `c.req.raw.signal`
 *  (cancelled when the client disconnects). Long-running fs work,
 *  fetch calls, and Worker dispatches should plumb this signal so a
 *  drop tears down the in-flight work instead of leaving it dangling.
 *  `withTimeout(signal, ms)` adds a deadline that fires `AbortError`
 *  if the call runs past `ms` even when the client is still attached. */

export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`aborted after ${ms}ms`)
    this.name = 'TimeoutError'
  }
}

/** Combine a parent signal (client disconnect) with a deadline.
 *  Either firing aborts the returned signal. */
export function withTimeout(parent: AbortSignal | undefined, ms: number): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController()
  const onParent = (): void => { ctrl.abort(parent?.reason) }
  if (parent) {
    if (parent.aborted) ctrl.abort(parent.reason)
    else parent.addEventListener('abort', onParent, { once: true })
  }
  const timer = setTimeout(() => { ctrl.abort(new TimeoutError(ms)) }, ms)
  if (ctrl.signal.aborted) clearTimeout(timer)
  const cancel = (): void => {
    clearTimeout(timer)
    if (parent) parent.removeEventListener('abort', onParent)
  }
  // Auto-cleanup once the signal settles (success path also clears the timer).
  ctrl.signal.addEventListener('abort', cancel, { once: true })
  return { signal: ctrl.signal, cancel }
}
