/** One way to read a message out of a `catch` binding (dsh writes this same
 *  function per module; lucky keeps one copy so the ladder cannot drift).
 *  A thrown value is `unknown`: it may be an `Error`, a platform object that
 *  carries a `message`, or anything at all. */

/** The message of an unknown thrown value, best effort — never throws itself. */
export function errorMessage(error: unknown): string {
  try {
    if (error instanceof Error) return error.message
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
      return error.message
    }
  } catch {
    /* a hostile getter still yields a string, just not a useful one */
  }
  return String(error)
}
