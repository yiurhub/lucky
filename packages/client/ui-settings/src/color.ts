import { useSyncExternalStore } from 'react'

/** #rrggbb → rgba(r,g,b,a). Shared by the pages that derive alpha tints
 *  (usage gradients/heatmap, memory graph) from a theme accent. */
export function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return `rgba(0, 0, 0, ${alpha})`
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

// Chart colors are read from computed CSS custom properties; a theme swap
// (palette attribute, token override, theme layer) must re-read them. The
// ui-theme runtime doesn't declare a dep on these panels, so watch the
// document mutations it already writes instead of pulling it in.
let themeRevision = 0
const themeListeners = new Set<() => void>()
let themeObserver: MutationObserver | null = null
let themeMedia: MediaQueryList | null = null

function emitThemeRevision(): void {
  themeRevision += 1
  for (const listener of [...themeListeners]) listener()
}

function onThemeMediaChange(): void {
  emitThemeRevision()
}

function subscribeThemeRevision(listener: () => void): () => void {
  themeListeners.add(listener)
  if (themeObserver === null && typeof document !== 'undefined') {
    themeObserver = new MutationObserver(emitThemeRevision)
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
    themeObserver.observe(document.head, { childList: true, subtree: true, characterData: true })
    themeMedia = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null
    themeMedia?.addEventListener('change', onThemeMediaChange)
  }
  return () => {
    themeListeners.delete(listener)
    if (themeListeners.size === 0 && themeObserver !== null) {
      themeObserver.disconnect()
      themeObserver = null
      themeMedia?.removeEventListener('change', onThemeMediaChange)
      themeMedia = null
    }
  }
}

/** Current theme revision — bumps when the document palette or token layers
 *  change, so memoized `getComputedStyle` token reads refresh. */
export function useThemeRevision(): number {
  return useSyncExternalStore(subscribeThemeRevision, () => themeRevision, () => 0)
}
