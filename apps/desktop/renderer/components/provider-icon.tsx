// Brand provider icon — cc-switch port (`src/components/ProviderIcon.tsx`).
// Three render paths, in priority order:
//   1. inline SVG from the extracted registry (monochrome icons tint via
//      `color: effectiveColor` — their markup uses fill="currentColor"),
//   2. URL-based raster/large icons as <img>,
//   3. initials fallback (first two letters of the provider name).
// `effectiveColor` = explicit `color` prop → the registry's defaultColor
// (unless "currentColor") → undefined (inherit).

import { useMemo } from 'react';
import { getIcon, hasIcon, getIconMetadata, getIconUrl, isUrlIcon } from '@renderer/icons/extracted';

export interface ProviderIconProps {
  /** Registry icon name (e.g. "anthropic", "deepseek"). */
  icon?: string;
  /** Provider name — used for the fallback initials + title. */
  name: string;
  /** Explicit tint; overrides the registry defaultColor. */
  color?: string;
  /** Width/height in px (number) or any CSS size string. */
  size?: number | string;
  className?: string;
  showFallback?: boolean;
}

const join = (cls: Array<string | undefined>): string => cls.filter(Boolean).join(' ');

export function ProviderIcon({
  icon,
  name,
  color,
  size = 32,
  className,
  showFallback = true,
}: ProviderIconProps): React.JSX.Element | null {
  const iconSvg = useMemo(() => {
    if (icon && !isUrlIcon(icon) && hasIcon(icon)) return getIcon(icon);
    return '';
  }, [icon]);
  const iconUrl = useMemo(() => {
    if (icon && isUrlIcon(icon)) return getIconUrl(icon);
    return '';
  }, [icon]);

  const sizeStyle = useMemo(() => {
    const v = typeof size === 'number' ? `${size}px` : size;
    return { width: v, height: v, fontSize: v, lineHeight: 1 };
  }, [size]);

  const effectiveColor = useMemo(() => {
    if (color && color.trim() !== '') return color;
    if (icon) {
      const meta = getIconMetadata(icon);
      if (meta?.defaultColor && meta.defaultColor !== 'currentColor') return meta.defaultColor;
    }
    return undefined;
  }, [color, icon]);

  if (iconSvg) {
    return (
      <span
        className={join(['provider-icon', className])}
        title={name}
        style={{ ...sizeStyle, color: effectiveColor }}
        dangerouslySetInnerHTML={{ __html: iconSvg }}
      />
    );
  }

  if (iconUrl) {
    return (
      <img
        src={iconUrl}
        alt={name}
        title={name}
        className={join(['provider-icon', className])}
        style={{ width: sizeStyle.width, height: sizeStyle.height }}
        loading="lazy"
      />
    );
  }

  if (showFallback) {
    const initials = name
      .split(' ')
      .map((w) => w[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
    const fallbackFontSize = typeof size === 'number' ? `${Math.max(size * 0.5, 12)}px` : '0.5em';
    return (
      <span className={join(['provider-icon provider-icon-fallback', className])} title={name} style={sizeStyle}>
        <span style={{ fontSize: fallbackFontSize }}>{initials}</span>
      </span>
    );
  }

  return null;
}
