import { useState } from "react";
import { useFrameLoop } from "./use-frame-loop.js";

/** Bounded line-reveal: visible window grows 1/tick up to `max`, then holds.
 *  Drives the fold animation in DiffView — a fresh tool result draws in
 *  under its connector before settling on `max` visible lines plus the
 *  fold tail. ~30 ticks ≈ 500 ms at the 16 ms frame loop. */
const REVEAL_STEPS = 30;

export function useReveal(max: number): number {
  const [step, setStep] = useState(0);
  useFrameLoop(true, 16, () => setStep((s) => (s < REVEAL_STEPS ? s + 1 : s)));
  if (step >= REVEAL_STEPS) return max;
  return Math.max(1, Math.round((step / REVEAL_STEPS) * max));
}