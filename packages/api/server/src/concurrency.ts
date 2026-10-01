// Process-wide in-flight cap. Throws on overflow so the Hono
// middleware can map to 503. Long-running streaming routes
// (chat SSE) bypass the cap — capping them would 503 the user's
// own stream under load.

const MAX_INFLIGHT = 64

let inflight = 0
/** Admission lock held around a desktop update handoff: while set, every new
 *  request is refused (same 503 mapping as slot overflow) and the admitted
 *  ones drain. */
let locked = false
let drained: (() => void) | undefined

export async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (locked || inflight >= MAX_INFLIGHT) throw new Error('server busy')
  inflight++
  try {
    return await fn()
  } finally {
    inflight--
    if (inflight === 0) drained?.()
  }
}

/** Whether the admission lock is held — the dsh host's own web server refuses
 *  new requests on the same fact. */
export function isAdmissionLocked(): boolean {
  return locked
}

/** Refuse new requests and wait for the admitted ones to finish. */
export async function lockAdmission(): Promise<void> {
  locked = true
  if (inflight === 0) return
  await new Promise<void>((resolve) => { drained = resolve })
  drained = undefined
}

/** Release the admission lock. */
export function unlockAdmission(): void {
  locked = false
}
