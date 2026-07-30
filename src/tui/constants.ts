/** Shared frame interval for the animation clock (~60fps). Ported from
 *  Claude-Code src/ink/constants.ts. The clock ticks at this base rate;
 *  subscribers (useAnimationFrame/useAnimationTimer/useInterval) throttle
 *  to their own cadence off the single shared tick. */
export const FRAME_INTERVAL_MS = 16;
