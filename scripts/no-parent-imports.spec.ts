/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..')
const SKIP = new Set(['node_modules', '.git', 'dist', 'lib', '.build', '.agents', '.vite'])
const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|css)$/u
const PARENT = '\\.\\.(?:\\/[^\'\"]*)?|\\.\\.'
const PATTERN = new RegExp(
  '(?:(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*|@import\\s*)[\'"]'
  + '|import\\s*\\(\\s*new\\s+URL\\s*\\(\\s*[\'"])(' + PARENT + ')[\'"]',
  'gu',
)

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, out)
    else if (SOURCE.test(entry.name)) out.push(path)
  }
  return out
}

describe('import specifiers', () => {
  it('never uses parent-relative paths', () => {
    const violations: string[] = []
    for (const file of walk(ROOT)) {
      const content = readFileSync(file, 'utf8')
      for (const match of content.matchAll(PATTERN)) {
        violations.push(`${relative(ROOT, file).replaceAll('\\', '/')}: ${match[1]}`)
      }
    }
    expect(violations).toEqual([])
  })
})
