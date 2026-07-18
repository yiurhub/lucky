// CC `figures` package shim — the actual npm package (`figures@6`) just
// exports platform-aware arrow/figure glyphs. We only need the two CC
// uses in the spinner: `arrowDown` / `arrowUp`. The terminal-only
// unicode chars are fine on every platform Lucky supports
// (Windows Terminal, macOS Terminal, iTerm, GNOME Terminal, etc. all
// render ↓↑). If we ever need platform-aware falls-back (e.g. CMD
// without UTF-8), pull the `figures` npm package instead — for now
// keep the dependency surface tight.
export const figures = {
  arrowDown: '↓',
  arrowUp: '↑',
} as const;
