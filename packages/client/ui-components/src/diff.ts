/**
 * Unified-diff parsing — minimal local implementation.
 * Ported from upstream without external dependencies.
 */
import { t } from './locales.js'

export interface FileChangeInfo {
  /** File name */
  file_name: string
  /** Full path */
  fullPath: string
  /** Number of insertions */
  insertions: number
  /** Number of deletions */
  deletions: number
  /** Raw diff content */
  diff: string
}

/** Parse file path from diff content. Supports `Index:`, `+++ b/` (git) and
  `--- a/` formats. */
function parseFilePathFromDiff(diffContent: string): string | null {
  const lines = diffContent.split('\n')
  for (const line of lines) {
    if (line.startsWith('Index: ')) return line.substring(7).trim()
  }
  for (const line of lines) {
    if (line.startsWith('+++ b/')) return line.substring(6).trim()
  }
  for (const line of lines) {
    if (line.startsWith('--- a/')) return line.substring(6).trim()
  }
  return null
}

/** Parse a unified diff string into file info + change statistics. */
export const parseDiff = (diff: string, file_nameHint?: string): FileChangeInfo => {
  const lines = diff.split('\n')
  const gitLine = lines.find(line => line.startsWith('diff --git'))
  const unknownFile = t('diff.unknownFile')
  let file_name = file_nameHint || unknownFile
  let fullPath = file_nameHint || unknownFile
  if (gitLine) {
    const match = gitLine.match(/diff --git a\/(.+) b\/(.+)/)
    if (match) {
      fullPath = match[1]
      file_name = fullPath.split('/').pop() || fullPath
    }
  } else {
    const parsedPath = parseFilePathFromDiff(diff)
    if (parsedPath) {
      fullPath = parsedPath
      file_name = parsedPath.split(/[\\/]/).pop() || parsedPath
    } else if (file_nameHint) {
      file_name = file_nameHint.split(/[\\/]/).pop() || file_nameHint
      fullPath = file_nameHint
    }
  }
  let insertions = 0
  let deletions = 0
  let oldLeft = 0
  let newLeft = 0
  const countOf = (spec: string): number => {
    const comma = spec.indexOf(',')
    return comma < 0 ? 1 : Number(spec.slice(comma + 1))
  }
  for (const line of lines) {
    if (oldLeft === 0 && newLeft === 0) {
      // Outside a hunk only headers live here; an added line whose content
      // starts with `++` must not be mistaken for one once a hunk opens.
      const hunk = /^@@ -(\d+(?:,\d+)?) \+(\d+(?:,\d+)?) @@/.exec(line)
      if (hunk) {
        oldLeft = countOf(hunk[1])
        newLeft = countOf(hunk[2])
      }
      continue
    }
    if (line.startsWith('\\')) continue
    if (line.startsWith('+')) {
      insertions++
      newLeft = Math.max(0, newLeft - 1)
    } else if (line.startsWith('-')) {
      deletions++
      oldLeft = Math.max(0, oldLeft - 1)
    } else if (line.startsWith(' ') || line === '') {
      oldLeft = Math.max(0, oldLeft - 1)
      newLeft = Math.max(0, newLeft - 1)
    }
  }
  return { file_name, fullPath, insertions, deletions, diff }
}
