// Theme-derived chart chrome. The settings window is a light macOS surface
// themed by CSS tokens, so "system theme" here means: the primary
// data hue is the user's accent (--lucky-alias-state-business-primary), and every neutral reads the same `--lucky-*`
// custom properties the rest of the UI uses. Chart options memoize on the
// returned object, so switching accent re-themes the charts in place.

import { useMemo } from 'react'
import { useThemeRevision } from '@lucky/ui-settings/color.js'

export interface ChartTheme {
  /** Primary data hue — the user's theme accent (tokens line, heatmap ramp). */
  accent: string
  /** Positive hue — `--lucky-alias-state-success-primary` (cache hits, hit rate). */
  ok: string
  /** Warning hue — `--lucky-alias-state-warn-primary` (input miss / cache write). */
  warning: string
  /** Danger hue — `--lucky-alias-state-error-primary` (4th categorical hue for the trend). */
  danger: string
  /** Axis / tick label colour. */
  textDim: string
  /** Muted label colour (markline value, heatmap legend text). */
  textMuted: string
  /** Split / grid line colour. */
  grid: string
  /** Surface colour (symbol border). */
  surface: string
}

/** Read the theme tokens once per theme revision. Memoized so chart options
 *  can depend on the result without re-reading computed styles on every
 *  render; the revision re-reads on light/dark or token-layer changes. Every
 *  colour below is a lucky theme token — no invented hexes. */
export function useChartTheme(): ChartTheme {
  const revision = useThemeRevision()
  return useMemo(
    () => {
      const s = getComputedStyle(document.body)
      const v = (name: string, fb: string) => s.getPropertyValue(name).trim() || fb
      return {
        accent: v('--lucky-alias-state-business-primary', '#0071e3'),
        ok: v('--lucky-alias-state-success-primary', '#34c759'),
        warning: v('--lucky-alias-state-warn-primary', '#ff9f0a'),
        danger: v('--lucky-alias-state-error-primary', '#d70015'),
        textDim: v('--lucky-alias-label-tertiary', '#86868b'),
        textMuted: v('--lucky-alias-label-secondary', '#6e6e73'),
        grid: v('--lucky-alias-border-l1', 'rgba(0,0,0,0.06)'),
        surface: v('--lucky-alias-bg-layer-1', '#ffffff'),
      }
    },
    [revision],
  )
}
