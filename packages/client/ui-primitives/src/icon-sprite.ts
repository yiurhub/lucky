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
  // One HTML parse for every glyph (the old DOMParser loop parsed one XML
  // document per symbol — hundreds of parses on the boot path).
  const template = document.createElement('template')
  template.innerHTML = `<svg xmlns="${SVG_NS}">${
    Object.entries(ICON_SYMBOLS)
      .map(([id, markup]) => markup.replace(/^<svg\b/, `<svg data-symbol-id="${id}"`))
      .join('')
  }</svg>`
  const roots = template.content.querySelector('svg')?.children ?? []
  for (const root of Array.from(roots)) {
    const symbol = document.createElementNS(SVG_NS, 'symbol')
    for (const { name, value } of Array.from(root.attributes)) {
      if (name !== 'data-symbol-id' && !DROPPED_ATTRIBUTES.has(name)) symbol.setAttribute(name, value)
    }
    const id = root.getAttribute('data-symbol-id')
    if (id !== null) symbol.id = id
    for (const node of Array.from(root.childNodes)) symbol.append(document.importNode(node, true))
    sprite.append(symbol)
  }
  document.body.prepend(sprite)
  return () => { sprite.remove() }
}
