// Shimmer placeholder for loading states. The sheen is a CSS keyframe
// sweep over a token-tinted block; colour, radius and timing all read
// from design tokens. Pass `delay` to stagger a list of skeletons so
// they cascade in instead of flashing as one block.

import type { CSSProperties } from 'react'

type Variant = 'block' | 'text' | 'circle'

export interface SkeletonProps {
  /** `block` (default) fills its box; `text` is a single cap-height
   *  line; `circle` is a round dot/avatar sized by `height` alone. */
  variant?: Variant
  width?: number | string
  height?: number | string
  /** border-radius; defaults follow the variant (circle → 50%,
   *  otherwise the shared --r-sm token). */
  radius?: number | string
  /** Entrance stagger in ms — feeds the CSS `--skel-delay` var. */
  delay?: number
  className?: string
  style?: CSSProperties
}

/** Normalise a width/height/radius value to a CSS string. Numbers are
 *  px; strings pass through; undefined falls back to the caller's
 *  variant default. */
function size(v: number | string | undefined, fallback?: string): string | undefined {
  if (v === undefined) return fallback
  return typeof v === 'number' ? `${v}px` : v
}

export function Skeleton({
  variant = 'block',
  width,
  height,
  radius,
  delay = 0,
  className,
  style,
}: SkeletonProps): React.JSX.Element {
  const resolvedHeight = size(height, variant === 'text' ? '0.9em' : undefined)
  // A circle defaults its width to its height so callers size it
  // with a single dimension (matches how dots/avatars are specced).
  const resolvedWidth = size(width, variant === 'circle' ? resolvedHeight : undefined)
  const resolvedRadius = size(radius, variant === 'circle' ? '50%' : undefined)
  const fullRound = resolvedRadius !== undefined && (
    resolvedRadius === '50%' || resolvedRadius === '100%'
    || (resolvedRadius.endsWith('px') && Number.parseFloat(resolvedRadius) >= 99))
  const css = {
    width: resolvedWidth,
    height: resolvedHeight,
    borderRadius: resolvedRadius,
    ...(fullRound ? { cornerShape: 'round' as const } : {}),
    ...style,
    // Custom prop the keyframes read for the staggered entrance.
    '--skel-delay': `${delay}ms`,
  } as CSSProperties
  return (
    <span
      className={['ui-skeleton', className].filter(Boolean).join(' ')}
      data-variant={variant}
      style={css}
      aria-hidden="true"
    />
  )
}
