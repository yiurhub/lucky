/** Minimal easing curves for any tweened numeric UI (progress steps, fades).
 *  Pure functions — no DOM dependency, terminal-safe. */
export const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);

export const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
