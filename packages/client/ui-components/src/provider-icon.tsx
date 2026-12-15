// Brand provider icon — cc-switch port (`src/components/ProviderIcon.tsx`).
// Three render paths, in priority order:
//   1. inline SVG from the extracted registry (monochrome icons tint via
//      `color: effectiveColor` — their markup uses fill="currentColor"),
//   2. URL-based raster/large icons as <img>,
//   3. monogram fallback — two characters on a name-derived tint.
// `effectiveColor` = explicit `color` prop → the registry's defaultColor
// (unless "currentColor") → undefined (inherit).

import { useMemo, type CSSProperties } from 'react'
import { getIcon, hasIcon, getIconMetadata, getIconUrl, isUrlIcon } from './icons/extracted/index.js'

export interface ProviderIconProps {
  /** Registry icon name (e.g. "anthropic", "deepseek"). */
  icon?: string
  /** Image source served by the app (e.g. a cc-switch-extracted icon URL).
   *  Wins over the local registry copy when present. */
  iconUrl?: string
  /** Provider name — used for the fallback initials + title. */
  name: string
  /** Explicit tint; overrides the registry defaultColor. */
  color?: string
  /** Width/height in px (number) or any CSS size string. */
  size?: number | string
  className?: string
  showFallback?: boolean
}

const join = (cls: Array<string | undefined>): string => cls.filter(Boolean).join(' ')

/** A custom image source (picked file / pasted URL) rather than a registry key. */
export function isCustomIconSource(icon: string): boolean {
  return /^(?:data:image\/|blob:|https?:\/\/|\/api\/)/i.test(icon)
}

/** Two-character monogram for a brand we hold no art for. The initials of the
 *  first two words, or the first two characters of a single-token name — a
 *  one-letter tile reads as a broken image rather than a mark. Punctuation is
 *  dropped first: a parenthetical qualifier must not become a glyph. */
export function monogram(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return '?'
  const first = words[0]
  if (words.length === 1) return first.slice(0, 2)
  return (first[0] + words[1][0]).toUpperCase()
}

/** Stable hue per name, so a provider without brand art keeps the same tile
 *  colour on every surface instead of one invented per render. */
export function monogramHue(name: string): number {
  let h = 0
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360
  return h
}

export function ProviderIcon({
  icon,
  iconUrl: explicitIconUrl,
  name,
  color,
  size = 32,
  className,
  showFallback = true,
}: ProviderIconProps): React.JSX.Element | null {
  const iconSvg = useMemo(() => {
    if (explicitIconUrl) return ''
    if (icon && !isUrlIcon(icon) && hasIcon(icon)) return getIcon(icon)
    return ''
  }, [icon, explicitIconUrl])
  const iconUrl = useMemo(() => {
    if (explicitIconUrl) return explicitIconUrl
    if (!icon) return ''
    if (isUrlIcon(icon)) return getIconUrl(icon)
    return isCustomIconSource(icon) ? icon : ''
  }, [icon, explicitIconUrl])

  const sizeStyle = useMemo(() => {
    const v = typeof size === 'number' ? `${size}px` : size
    return { width: v, height: v, fontSize: v, lineHeight: 1 }
  }, [size])

  const effectiveColor = useMemo(() => {
    if (color && color.trim() !== '') return color
    if (icon) {
      const meta = getIconMetadata(icon)
      if (meta?.defaultColor && meta.defaultColor !== 'currentColor') return meta.defaultColor
    }
    return undefined
  }, [color, icon])

  if (iconSvg) {
    return (
      <span
        className={join(['provider-icon', className])}
        title={name}
        style={{ ...sizeStyle, color: effectiveColor }}
        dangerouslySetInnerHTML={{ __html: iconSvg }}
      />
    )
  }

  if (iconUrl) {
    return (
      <img
        src={iconUrl}
        alt={name}
        title={name}
        className={join(['provider-icon', className])}
        style={{ width: sizeStyle.width, height: sizeStyle.height, objectFit: 'contain' }}
        referrerPolicy="no-referrer"
        loading="lazy"
      />
    )
  }

  if (showFallback) {
    const text = monogram(name)
    const fallbackFontSize =
      typeof size === 'number' ? `${Math.max(size * (text.length > 1 ? 0.4 : 0.5), 10)}px` : '0.45em'
    return (
      <span
        className={join(['provider-icon provider-icon-fallback', className])}
        title={name}
        style={{ ...sizeStyle, '--provider-icon-hue': String(monogramHue(name)) } as CSSProperties}
      >
        <span style={{ fontSize: fallbackFontSize }}>{text}</span>
      </span>
    )
  }

  return null
}
