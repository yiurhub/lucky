/** Source marker for model-selection writes. dsh's picker and this app's own
 *  routes call the same `SessionController.selectModel`; a pick made in the
 *  dsh window is mirrored onto the bound conversation, while self-initiated
 *  picks must not be mirrored back. */

let selfPicks = 0

/** Run one model-selection write this app initiated. */
export async function markSelfPick<T>(run: () => Promise<T>): Promise<T> {
  selfPicks += 1
  try {
    return await run()
  } finally {
    selfPicks -= 1
  }
}

/** Whether the selection event being dispatched came from this app's write. */
export function isSelfPick(): boolean {
  return selfPicks > 0
}
