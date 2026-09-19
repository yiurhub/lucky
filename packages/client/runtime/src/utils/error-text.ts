/** The browser-side twin of `@lucky/util-core/errors.js` — the renderer cannot
 *  import a Node package, but the ladder for reading a message out of an
 *  unknown thrown value has to read the same on both sides. */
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
