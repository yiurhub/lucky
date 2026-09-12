// Skills / MCP / Tools all render the plugin-market row card now, so a
// single 120px seeds the AdaptiveGridSkeleton for all of them.
export const CARD_ROW_PX = 120;

// Entrance stagger shared by every hit-list surface — the three installed
// lists, the hub hits above them, and the skeleton that stands in for
// them — so the whole page rises on one rhythm.
export const ROW_STAGGER_MS = 50;

/** `--row-delay` for the i-th row; the cap keeps a long list from waiting
 *  out a stale queue. */
export const rowDelay = (i: number): string => `${Math.min(i, 8) * ROW_STAGGER_MS}ms`;

// Icon-chip initial shared by every hit-card row (search hits + the
// installed lists).
export function tileInitial(name: string): string {
  const ch = name.trim().charAt(0);
  return (ch || '?').toUpperCase();
}
