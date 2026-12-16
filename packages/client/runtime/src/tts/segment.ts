/** Streaming speech segmentation: raw markdown text → speakable sentences.
 *  Intl.Segmenter (standard Unicode sentence boundaries) handles punctuation
 *  and abbreviations; a short opener stays attached to the next sentence so
 *  it never becomes its own synthesis request. Pure module — pinned by
 *  segment.selfcheck.mts without a browser. */

const SEGMENTER = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter(undefined, { granularity: 'sentence' })
  : null

/** Speech form of one prose segment: markdown structure removed. */
export function cleanSpeech(text: string): string {
  const s = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[\p{Extended_Pictographic}️]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return /[\p{L}\p{N}]/u.test(s) ? s : ''
}

/** Split streamed text into complete raw sentence pieces, keeping a short
 *  opener attached to the next sentence and leaving an unterminated tail. */
export function sliceSpeech(text: string, minLen: number): { complete: string[]; remainder: string } {
  const complete: string[] = []
  let pending = ''
  const emit = (raw: string): void => {
    const candidate = pending + raw
    if (candidate.trim().length < minLen) {
      pending = candidate
      return
    }
    pending = ''
    complete.push(candidate)
  }
  const closed = (piece: string): boolean => /[。！？.!?\n][)"'”’\]]*\s*$/u.test(piece)
  const segmentsOf = (line: string): string[] =>
    SEGMENTER
      ? [...SEGMENTER.segment(line)].map(part => part.segment)
      : line.match(/[^。！？.!?\n]+[。！？.!?\n]?/g) ?? [line]

  let start = 0
  for (;;) {
    const nl = text.indexOf('\n', start)
    if (nl < 0) break
    for (const piece of segmentsOf(text.slice(start, nl + 1))) emit(piece)
    start = nl + 1
  }
  const lastLine = text.slice(start)
  if (lastLine.length > 0) {
    const pieces = segmentsOf(lastLine)
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i] ?? ''
      if (i === pieces.length - 1 && !closed(piece)) {
        return { complete, remainder: pending + piece }
      }
      emit(piece)
    }
  }
  return { complete, remainder: pending }
}
