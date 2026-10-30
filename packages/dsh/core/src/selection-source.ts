/** Source marker for model-selection writes. dsh's picker and lucky's own
 *  routes call the same `SessionController.selectModel`; a pick made in the
 *  dsh window is mirrored onto the conversation lucky's windows are bound to,
 *  while lucky-initiated picks must not be mirrored back. */

let luckyPicks = 0

/** Run one model-selection write lucky itself initiated. */
export async function markLuckyPick<T>(run: () => Promise<T>): Promise<T> {
  luckyPicks += 1
  try {
    return await run()
  } finally {
    luckyPicks -= 1
  }
}

/** Whether the selection event being dispatched came from lucky's own write. */
export function isLuckyPick(): boolean {
  return luckyPicks > 0
}
