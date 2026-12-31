// Tool-status bubble markup. Kept free of anime.js so the pet window's chat
// store (which builds these strings on tool frames) does not pull the
// animation library into the first-paint graph; the bubble overlay binds the
// motion through `playBubbleAnime`.

import { t } from '@lucky/client-runtime/locales.js'

/** Escape a tool name for safe interpolation into the anime HTML string. */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  )
}

// 12-tick radial spinner = the iconic macOS wait indicator. Each tick is
// phased by `--i` (CSS rotates it to its angle and staggers the pulse via
// animation-delay), so the running state costs a compositor-only CSS animation
// instead of a perpetual JS rAF loop.
const SPIN_TICKS = 12

/** Build the animated HTML for a tool-status bubble.
 *  `name` is the tool name (escaped); `status` picks the running/done scene. */
export function toolBubbleAnime(name: string, status: 'running' | 'done'): string {
  const safe = escapeHtml(name)
  const ticks = Array.from({ length: SPIN_TICKS }, (_, i) => `<i style="--i:${i}"></i>`).join('')
  if (status === 'running') {
    return `<span class="ta-name">${safe}</span>` + `<span class="ta-spin" aria-label="${escapeHtml(t('tool.running'))}">${ticks}</span>`
  }
  return (
    `<span class="ta-name">${safe}</span>` +
    `<span class="ta-done" aria-label="${escapeHtml(t('tool.done'))}">` +
    '<svg class="ta-done-svg" viewBox="0 0 24 24">' +
    '<circle class="ta-ring" cx="12" cy="12" r="10" pathLength="1"></circle>' +
    '<path class="ta-check" d="M7 12.6l3.1 3.1 6.9-6.9" pathLength="1"></path>' +
    '</svg>' +
    '<span class="ta-sparkle" aria-hidden="true">✦</span>' +
    '</span>'
  )
}
