/** Mark the sounding span in markdown source without breaking block syntax.
 *
 *  Sentinels must land INSIDE a block's content — after a heading/list/quote
 *  prefix and inside table cells — otherwise markdown-it closes the block
 *  before the span opens (a paragraph break between OPEN and CLOSE renders an
 *  empty span in the previous paragraph and the sounding text gets no sweep).
 */

export const SPEECH_OPEN = '\u0001'
export const SPEECH_CLOSE = '\u0002'

/** Blockquote markers, then at most one heading/list marker. */
const BLOCK_PREFIX = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:#{1,6}[ \t]+|(?:[-*+]|\d+[.)])[ \t]+)?/
const TABLE_ROW = /^[ \t]*\|/
const TABLE_DELIMITER = /^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/
const HR_LINE = /^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/

function trimRange(text: string, from: number, to: number): [number, number] {
  let s = from
  let e = to
  while (s < e && /\s/.test(text[s] ?? '')) s++
  while (e > s && /\s/.test(text[e - 1] ?? '')) e--
  return [s, e]
}

function markTableRow(body: string, from: number, to: number): string {
  let out = ''
  let i = 0
  while (i < body.length) {
    const pipe = body.indexOf('|', i)
    const end = pipe === -1 ? body.length : pipe
    let cell = body.slice(i, end)
    const a = Math.max(from, i)
    const b = Math.min(to, end)
    if (a < b) {
      const [s, e] = trimRange(cell, a - i, b - i)
      if (s < e) cell = cell.slice(0, s) + SPEECH_OPEN + cell.slice(s, e) + SPEECH_CLOSE + cell.slice(e)
    }
    out += cell
    if (pipe === -1) break
    out += '|'
    i = pipe + 1
  }
  return out
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/

/** Mark a range inside a fenced code block: only code content lines take
 *  sentinels, never the fence delimiters (a sentinel on a delimiter breaks
 *  the fence and stops markdown-it rendering a code block at all). */
function markCodeLine(body: string, from: number, to: number): string {
  const trimmed = trimRange(body, from, to)
  const [s, e] = trimmed
  if (s >= e) return body
  return body.slice(0, s) + SPEECH_OPEN + body.slice(s, e) + SPEECH_CLOSE + body.slice(e)
}

function markLine(body: string, from: number, to: number): string {
  if (TABLE_DELIMITER.test(body) || HR_LINE.test(body)) return body
  if (TABLE_ROW.test(body)) return markTableRow(body, from, to)
  const trimmed = trimRange(body, from, to)
  let s = trimmed[0]
  const e = trimmed[1]
  if (s >= e) return body
  const prefix = BLOCK_PREFIX.exec(body)?.[0].length ?? 0
  if (s < prefix) {
    s = prefix
    while (s < e && /\s/.test(body[s] ?? '')) s++
  }
  if (s >= e) return body
  return body.slice(0, s) + SPEECH_OPEN + body.slice(s, e) + SPEECH_CLOSE + body.slice(e)
}

/**
 * Wrap the raw source range `[start, end)` in highlight sentinels.
 * @param source - markdown source revealed so far (the range is inside it).
 * @param start - raw start offset of the sounding segment.
 * @param end - raw end offset (inclusive of trailing text, exclusive bound).
 * @returns the source with at least one sentinel pair when the range is non-empty.
 */
export function markSounding(source: string, start: number, end: number): string {
  const from = Math.max(0, Math.min(start, source.length))
  const to = Math.max(from, Math.min(end, source.length))
  if (to <= from) return source
  let out = ''
  let pos = 0
  let fence: { char: string; length: number } | null = null
  while (pos < source.length) {
    const nl = source.indexOf('\n', pos)
    const lineEnd = nl === -1 ? source.length : nl
    const line = source.slice(pos, lineEnd)
    const a = Math.max(from, pos)
    const b = Math.min(to, lineEnd)
    const fenceMatch = FENCE.exec(line)
    const marker = fenceMatch?.[1]
    if (fence === null) {
      if (marker !== undefined) {
        // Opening delimiter: keep it verbatim so the code block still parses.
        fence = { char: marker.charAt(0), length: marker.length }
        out += line
      } else {
        out += a < b ? markLine(line, a - pos, b - pos) : line
      }
    } else {
      const closing = marker !== undefined
        && marker.charAt(0) === fence.char
        && marker.length >= fence.length
        && (fenceMatch?.[2] ?? '').trim() === ''
      if (closing) {
        fence = null
        out += line
      } else {
        out += a < b ? markCodeLine(line, a - pos, b - pos) : line
      }
    }
    if (nl === -1) break
    out += '\n'
    pos = nl + 1
  }
  return out
}
