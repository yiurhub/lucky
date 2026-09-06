// Skills / MCP / Tools all render the plugin-market row card now, so a
// single 120px seeds the AdaptiveGridSkeleton for all of them.
export const CARD_ROW_PX = 120;

// Icon-chip initial shared by every hit-card row (search hits + the
// installed lists).
export function tileInitial(name: string): string {
  const ch = name.trim().charAt(0);
  return (ch || '?').toUpperCase();
}
