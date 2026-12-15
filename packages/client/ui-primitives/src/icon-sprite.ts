/** Document icon sprite for dsh's primitive icons.
 *
 *  dsh's icon components render `<svg><use href="#dsw-icon-…"></use></svg>`
 *  and expect a hidden `<symbol>` sprite in the document. dsh's own theme
 *  plugin mounts it; lucky's documents load only the token sheets, so without
 *  this every dsh icon (the bubble Think row, list checks, console glyphs)
 *  renders empty. The conversion mirrors dsh's ui-theme icon-sprite: strip the
 *  per-rendering root attributes and keep each artwork as one reusable symbol.
 */

import { ICON_SYMBOLS } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/artwork.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'
/** Root attributes that size or label one rendering, not the reusable artwork. */
const DROPPED_ATTRIBUTES = new Set(['width', 'height', 'xmlns', 'class', 'aria-hidden'])

/** Mount the sprite on `document.body`; the returned disposer removes it. */
export function installIconSprite(): () => void {
  if (typeof document === 'undefined') return () => {}
  if (document.querySelector('[data-dsh-icon-sprite]') !== null) return () => {}
  const sprite = document.createElementNS(SVG_NS, 'svg')
  sprite.setAttribute('aria-hidden', 'true')
  sprite.setAttribute('data-dsh-icon-sprite', '')
  sprite.style.cssText = 'position: absolute; width: 0; height: 0; overflow: hidden'
  for (const [id, markup] of Object.entries(ICON_SYMBOLS)) {
    const root = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement
    const symbol = document.createElementNS(SVG_NS, 'symbol')
    for (const { name, value } of root.attributes) {
      if (!DROPPED_ATTRIBUTES.has(name)) symbol.setAttribute(name, value)
    }
    symbol.id = id
    symbol.append(...[...root.childNodes].map(node => document.importNode(node, true)))
    sprite.append(symbol)
  }
  document.body.prepend(sprite)
  return () => { sprite.remove() }
}
