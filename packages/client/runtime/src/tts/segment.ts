/** Speech text helpers over textlint's markdown-to-ast parser and
 *  sentence-splitter boundaries: markdown structure becomes prose text while
 *  raw source offsets stay exact for the bubble's reveal and highlight. */
import { parse } from '@textlint/markdown-to-ast'
import { split as splitSentences } from 'sentence-splitter'

export interface SegmentPart {
  raw: string
  text: string
}

interface AnyNode {
  type: string
  value?: string
  raw?: string
  range?: readonly [number, number]
  children?: readonly AnyNode[]
}
interface Run {
  text: string
  rawStart: number
  rawEnd: number
}
interface Unit {
  rawStart: number
  rawEnd: number
  text: string
  runs: Run[]
}
interface SentenceNode {
  type: string
  range?: readonly [number, number]
  children?: readonly { type: string }[]
}

const startOf = (node: AnyNode): number => node.range?.[0] ?? 0
const endOf = (node: AnyNode): number => node.range?.[1] ?? startOf(node)

function addRun(runs: Run[], text: string, node: AnyNode): void {
  if (text.length === 0) return
  runs.push({ text, rawStart: startOf(node), rawEnd: endOf(node) })
}

function addSpace(runs: Run[], offset: number): void {
  runs.push({ text: ' ', rawStart: offset, rawEnd: offset })
}

function isUrlLabel(text: string): boolean {
  const lower = text.toLowerCase()
  return lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('www.')
}

function collectInline(node: AnyNode, runs: Run[]): void {
  switch (node.type) {
    case 'Str':
    case 'Code':
      addRun(runs, node.value ?? '', node)
      return
    case 'Break':
    case 'Image':
    case 'ImageReference':
    case 'Html':
    case 'Comment':
      addSpace(runs, startOf(node))
      return
    case 'Emphasis':
    case 'Strong':
    case 'Delete':
      for (const child of node.children ?? []) collectInline(child, runs)
      return
    case 'Link':
    case 'LinkReference': {
      const text = (node.children ?? []).map(child => child.value ?? '').join('').trim()
      // Autolinks carry the URL itself as their label; speak link names only.
      if (isUrlLabel(text)) addSpace(runs, startOf(node))
      else for (const child of node.children ?? []) collectInline(child, runs)
      return
    }
    default:
      if (typeof node.value === 'string') addRun(runs, node.value, node)
      else for (const child of node.children ?? []) collectInline(child, runs)
  }
}

function pushUnit(node: AnyNode, runs: Run[], units: Unit[]): void {
  units.push({ rawStart: startOf(node), rawEnd: endOf(node), text: runs.map(r => r.text).join(''), runs })
}

function collectUnits(node: AnyNode, units: Unit[]): void {
  switch (node.type) {
    case 'Document':
    case 'BlockQuote':
    case 'List':
    case 'ListItem':
      for (const child of node.children ?? []) collectUnits(child, units)
      return
    case 'Paragraph':
    case 'Header': {
      const runs: Run[] = []
      for (const child of node.children ?? []) collectInline(child, runs)
      pushUnit(node, runs, units)
      return
    }
    case 'Table': {
      const runs: Run[] = []
      for (const [ri, row] of (node.children ?? []).entries()) {
        if (ri > 0) addSpace(runs, startOf(row))
        for (const [ci, cell] of (row.children ?? []).entries()) {
          if (ci > 0) addSpace(runs, startOf(cell))
          for (const child of cell.children ?? []) collectInline(child, runs)
        }
      }
      pushUnit(node, runs, units)
      return
    }
    case 'CodeBlock':
    case 'Html':
    case 'HorizontalRule':
    case 'Definition':
    case 'ReferenceDef':
    case 'Comment':
      units.push({ rawStart: startOf(node), rawEnd: endOf(node), text: '', runs: [] })
      return
    default:
      if (node.children !== undefined) for (const child of node.children) collectUnits(child, units)
      else if (typeof node.value === 'string') units.push({ rawStart: startOf(node), rawEnd: endOf(node), text: node.value, runs: [] })
      else units.push({ rawStart: startOf(node), rawEnd: endOf(node), text: '', runs: [] })
  }
}

function parseUnits(text: string): Unit[] {
  const root = parse(text) as unknown as AnyNode
  const units: Unit[] = []
  collectUnits(root, units)
  return units
}

/** Collapse block/line whitespace into the single spaces TTS engines read. */
function normalizeSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function rawOffsetAt(unit: Unit, cleanEnd: number): number {
  if (cleanEnd <= 0) return unit.rawStart
  let cursor = 0
  let last = unit.rawStart
  for (const run of unit.runs) {
    const next = cursor + run.text.length
    if (cleanEnd <= cursor) return run.rawStart
    if (cleanEnd <= next) {
      const local = cleanEnd - cursor
      if (local >= run.text.length) return run.rawEnd
      const rawLength = run.rawEnd - run.rawStart
      if (rawLength === run.text.length) return run.rawStart + local
      return run.rawStart + Math.round((local / Math.max(1, run.text.length)) * rawLength)
    }
    cursor = next
    last = run.rawEnd
  }
  return Math.min(unit.rawEnd, last)
}

/** Stream markdown sentence parts with sentence-splitter: code blocks are
 *  silent raw parts, complete sentences stay raw-contiguous for bubble
 *  offsets, adjacent short sentences merge until they reach minLength, and
 *  the still-growing tail is held unless final. */
export function splitSegments(text: string, minLength: number, final: boolean): { parts: SegmentPart[]; consumed: number } {
  const min = Math.max(1, minLength)
  const units = parseUnits(text)
  const parts: SegmentPart[] = []
  let consumed = 0
  let groupText = ''
  let groupEnd = 0
  let stopped = false

  const emitGroup = (): void => {
    if (groupEnd <= consumed) return
    parts.push({ raw: text.slice(consumed, groupEnd), text: normalizeSpace(groupText) })
    consumed = groupEnd
    groupText = ''
    groupEnd = 0
  }

  for (let ui = 0; ui < units.length && !stopped; ui++) {
    const unit = units[ui]
    const isLast = ui === units.length - 1
    if (unit.text.trim().length === 0) {
      if (groupEnd > consumed) emitGroup()
      // A trailing fence/code block may still be receiving content; hold it
      // until a following block proves it closed, or the stream ends.
      if (!final && isLast) {
        stopped = true
        break
      }
      if (unit.rawEnd > consumed) {
        parts.push({ raw: text.slice(consumed, unit.rawEnd), text: '' })
        consumed = unit.rawEnd
      }
      continue
    }
    const sentences = (splitSentences(unit.text) as unknown as SentenceNode[]).filter(node => node.type === 'Sentence')
    for (let si = 0; si < sentences.length; si++) {
      const sentence = sentences[si]
      const range = sentence.range
      if (range === undefined) continue
      const lastChild = sentence.children?.at(-1)
      const complete = final || !isLast || si < sentences.length - 1 || lastChild?.type === 'Punctuation'
      if (!complete) {
        stopped = true
        break
      }
      const piece = normalizeSpace(unit.text.slice(range[0], range[1]))
      groupText = groupText ? `${groupText} ${piece}`.trim() : piece
      groupEnd = Math.max(groupEnd, rawOffsetAt(unit, range[1]))
      if (normalizeSpace(groupText).length >= min) emitGroup()
    }
  }
  if (final) {
    if (groupEnd > consumed) emitGroup()
    if (consumed < text.length) {
      parts.push({ raw: text.slice(consumed), text: '' })
      consumed = text.length
    }
  }
  return { parts, consumed }
}
