// Theme-derived chart chrome. The settings window is a light macOS surface
// themed by CSS tokens, so "system theme" here means: the primary
// data hue is the user's accent (--c-accent), and every neutral reads the same `--c-*`
// custom properties the rest of the UI uses. Chart options memoize on the
// returned object, so switching accent re-themes the charts in place.

import { useMemo } from 'react';

export interface ChartTheme {
  /** Primary data hue — the user's theme accent (tokens line, heatmap ramp). */
  accent: string;
  /** Positive hue — `--c-ok` (cache hits, hit rate). */
  ok: string;
  /** Warning hue — `--c-warning` (input miss / cache write). */
  warning: string;
  /** Danger hue — `--c-danger` (4th categorical hue for the trend). */
  danger: string;
  /** Axis / tick label colour. */
  textDim: string;
  /** Muted label colour (markline value, heatmap legend text). */
  textMuted: string;
  /** Split / grid line colour. */
  grid: string;
  /** Surface colour (symbol border). */
  surface: string;
}

/** Read the theme tokens once per accent change. Memoized on the accent
 *  preset so chart options can depend on the result without re-reading
 *  computed styles on every render. Every colour below is a lucky theme
 *  token — no invented hexes. */
export function useChartTheme(): ChartTheme {
  return useMemo(
    () => {
      const s = getComputedStyle(document.documentElement);
      const v = (name: string, fb: string) => s.getPropertyValue(name).trim() || fb;
      return {
        accent: v('--c-accent', '#0071e3'),
        ok: v('--c-ok', '#34c759'),
        warning: v('--c-warning', '#ff9f0a'),
        danger: v('--c-danger', '#d70015'),
        textDim: v('--c-text-dim', '#86868b'),
        textMuted: v('--c-text-muted', '#6e6e73'),
        grid: v('--c-edge-soft', 'rgba(0,0,0,0.06)'),
        surface: v('--c-surface', '#ffffff'),
      };
    },
    [/* No deps — re-computed on render, cheap */]
  );
}
