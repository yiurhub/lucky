/** DOM sweep marker for TTS-synced prose. Markdown is rendered by dsh's
 *  MarkdownText (React elements, no HTML string), so the sounding sentence is
 *  located in the rendered plain text and wrapped in the sweep span. */

/**
 * Wrap the rendered text matching `plain` (plain text of the sounding TTS
 * segment) in a span carrying `className`. The match may cross inline
 * elements; every text-node segment is wrapped in place. Whitespace runs are
 * compared collapsed, matching Markdown's rendered text.
 * @param root - Rendered markdown container.
 * @param plain - Plain text of the sounding segment.
 * @param className - Sweep span class.
 * @returns Whether a match was found and wrapped.
 */
export function wrapSounding(root: HTMLElement, plain: string, className: string): boolean {
  const query = plain.replace(/\s+/gu, ' ').trim()
  if (query === '') return false
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const chars: string[] = []
  const origins: Array<{ node: Text; offset: number }> = []
  let lastSpace = false
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node as Text
    const data = text.data
    for (let i = 0; i < data.length; i++) {
      const ch = data.charAt(i)
      if (/\s/u.test(ch)) {
        if (lastSpace) continue
        lastSpace = true
        chars.push(' ')
      } else {
        lastSpace = false
        chars.push(ch)
      }
      origins.push({ node: text, offset: i })
    }
  }
  const at = chars.join('').lastIndexOf(query)
  if (at < 0) return false
  const last = at + query.length - 1
  const segments = new Map<Text, { from: number; to: number }>()
  for (let i = at; i <= last; i++) {
    const origin = origins[i]
    const segment = segments.get(origin.node)
    if (segment === undefined) segments.set(origin.node, { from: origin.offset, to: origin.offset + 1 })
    else segment.to = Math.max(segment.to, origin.offset + 1)
  }
  for (const [node, { from, to }] of segments) {
    const parent = node.parentNode
    if (parent === null) continue
    const target = from > 0 ? node.splitText(from) : node
    const length = to - from
    const middle = length < target.length ? target.splitText(length) : target
    const span = document.createElement('span')
    span.className = className
    parent.insertBefore(span, middle)
    span.appendChild(middle)
  }
  return true
}
