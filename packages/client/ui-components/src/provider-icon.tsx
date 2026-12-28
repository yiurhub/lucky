// Brand provider icon — renders a server-served icon source (the built-in
// cc-switch plugin extracts local-app icons/URLs) with a monogram fallback.
// No brand art is bundled here: `iconUrl` / a custom data/http icon is the
// only art source.

import { useEffect, useMemo, useState, type CSSProperties } from 'react'

export interface ProviderIconProps {
  /** Custom image source or a provider source slug (used as key/fallback). */
  icon?: string
  /** Image source served by the app (e.g. an extracted cc-switch icon URL). */
  iconUrl?: string
  /** Provider name — used for the fallback initials + title. */
  name: string
  /** Explicit tint; overrides source-provided colour on custom sources. */
  color?: string
  /** Width/height in px (number) or any CSS size string. */
  size?: number | string
  className?: string
  showFallback?: boolean
}

const join = (cls: Array<string | undefined>): string => cls.filter(Boolean).join(' ')

/** A custom image source (picked file / pasted URL) rather than a slug. */
export function isCustomIconSource(icon: string): boolean {
  return /^(?:data:image\/|blob:|https?:\/\/|\/media\/)/i.test(icon)
}

/** Two-character monogram for a brand we hold no art for. */
export function monogram(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return '?'
  const first = words[0]
  if (words.length === 1) return first.slice(0, 2).toUpperCase()
  return (first[0] + words[1][0]).toUpperCase()
}

/** Stable hue per name, so a provider without art keeps the same tile colour. */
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
  const [failedSrc, setFailedSrc] = useState('')
  const iconSrc = useMemo(() => {
    if (explicitIconUrl) return explicitIconUrl
    if (icon && isCustomIconSource(icon)) return icon
    return ''
  }, [icon, explicitIconUrl])
  useEffect(() => { setFailedSrc('') }, [iconSrc])

  const sizeStyle = useMemo(() => {
    const v = typeof size === 'number' ? `${size}px` : size
    return { width: v, height: v, fontSize: v, lineHeight: 1 }
  }, [size])

  if (iconSrc && failedSrc !== iconSrc) {
    return (
      <img
        src={iconSrc}
        alt={name}
        title={name}
        className={join(['provider-icon', className])}
        style={{ width: sizeStyle.width, height: sizeStyle.height, objectFit: 'contain', color }}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => { setFailedSrc(iconSrc) }}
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
