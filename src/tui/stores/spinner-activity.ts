/** Per-turn activity probe for the bottom spinner. The streaming adapter
 *  mutates this on every token/tool/thinking chunk; the 50ms-animated spinner
 *  reads it each frame (no React subscription needed — its own clock drives
 *  re-renders, same as CC reading `responseLengthRef.current` per frame).
 *
 *  Two signals:
 *  - `responseChars`: running char count of the streaming assistant reply →
 *    the `↓ N tokens` live proxy (÷4, CC's leaderTokens approximation).
 *  - `lastActivityAt`: wall-clock of the most recent chunk → stall detection
 *    (quiet for >3s with no tool activity ramps the spinner toward stalledRed).
 *
 *  Held outside React so the adapter (non-React generator) can write it on the
 *  same tick a chunk arrives. Mirrors the phase-store idiom. */
export const spinnerActivity = {
  responseChars: 0,
  lastActivityAt: 0,
};

/** Zero both counters at the start of a turn (called alongside clearPhase). */
export function resetSpinnerActivity(): void {
  spinnerActivity.responseChars = 0;
  spinnerActivity.lastActivityAt = Date.now();
}

/** Mark progress. `charDelta` accumulates streamed reply chars; call with no
 *  arg for non-text activity (tool/thinking) that still counts as "alive". */
export function markSpinnerActivity(charDelta = 0): void {
  if (charDelta > 0) spinnerActivity.responseChars += charDelta;
  spinnerActivity.lastActivityAt = Date.now();
}
