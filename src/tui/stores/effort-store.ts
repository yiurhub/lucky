/** Session effort mirrored in memory so the 50ms spinner clock never touches
 *  disk or HTTP (the spinner renders per animation frame; stats I/O belongs
 *  outside it). Written by `/effort`, the ModelPicker commit, and the
 *  EffortNotice seeder (which refetches stats on usage bumps and session
 *  switches); read by SpinnerRow for the "thinking with X effort" suffix.
 *  Same mutable-store idiom as usage-store. */
let stored: string | undefined;

export function setStoredEffort(v: string | undefined): void {
  stored = v;
}

export function getStoredEffort(): string | undefined {
  return stored;
}
