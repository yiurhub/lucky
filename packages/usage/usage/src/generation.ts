/** Cross-module cache generation for the usage read layer: the writer bumps
 *  it after an insert so concurrent readers drop memoized row sets. */
let generation = 0

export function usageGeneration(): number {
  return generation
}

export function bumpUsageGeneration(): void {
  generation += 1
}
