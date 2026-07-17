import { useEffect, useState } from "react";

export interface RGB { r: number; g: number; b: number; }

/** Parse a "rgb(r,g,b)" theme string to components. Verbatim from
 *  Claude-Code/src/components/Spinner/utils.ts parseRGB. */
export function parseRGB(s: string | undefined): RGB | null {
  if (!s) return null;
  const m = s.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
}

/** Format components back to a CSS rgb() string Ink accepts as a color. */
export function toRGBColor(c: RGB): string {
  return `rgb(${c.r},${c.g},${c.b})`;
}

/** Linear interpolation between two colors. Verbatim from CC utils.ts
 *  interpolateColor (used by SpinnerGlyph/GlimmerMessage for the stall-red
 *  ramp and the thinking shimmer glow). */
export function interpolateColor(a: RGB, b: RGB, t: number): RGB {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

/** Ink ships no requestAnimationFrame; CC's `useAnimationFrame(50)` (from its
 *  ink fork) is replicated with an interval tick. Returns ms elapsed since
 *  mount — the `time` value CC's SpinnerAnimationRow derives everything from
 *  (frame index, glimmer position, elapsed timer, token counter). Pass null
 *  to freeze (reduced-motion). */
export function useAnimationFrame(intervalMs: number | null): number {
  const [time, setTime] = useState(0);
  useEffect(() => {
    if (intervalMs == null) return;
    const start = Date.now();
    const id = setInterval(() => setTime(Date.now() - start), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return time;
}

export const STALL_AFTER_MS = 3000;
/** Stall intensity 0..1 — 0 while the agent produced output within the last
 *  3s (or a tool is active), then ramps to 1 over the next 2s and holds.
 *  SpinnerGlyph/GlimmerMessage interpolate the accent toward stalledRed by
 *  this. CC tracks this in useStalledAnimation off a responseLength ref;
 *  lucky keys it off spinnerActivity.lastActivityAt. */
export function stalledIntensity(lastActivityAt: number, now: number, hasToolActivity: boolean): number {
  if (hasToolActivity) return 0;
  if (lastActivityAt === 0) return 0;
  const since = now - lastActivityAt;
  if (since < STALL_AFTER_MS) return 0;
  return Math.min(1, (since - STALL_AFTER_MS) / 2000);
}

/** CC utils.ts formatDuration: "<1s", "12s", "1m 03s". For the spinner's
 *  parenthesised elapsed suffix. */
export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem.toString().padStart(2, "0")}s`;
}

/** CC utils.ts formatNumber: 1.2K / 1.2M for the live token counter. */
export function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toString();
}
