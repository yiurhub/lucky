import { describe, expect, it } from 'vitest'
import { entriesChars, isSafeSegment, parseEntries, renderEntries, serializeEntries } from '@lucky/memory/notes.js'

describe('memory notes parsing', () => {
  it('parses bullets, strips headings, and deduplicates entries', () => {
    const text = '# MEMORY\n- alpha\n* beta\nalpha\n\n  - gamma  \n'
    expect(parseEntries(text)).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('round-trips entries through the on-disk bullet form', () => {
    const entries = ['one', 'two\nlines']
    const text = serializeEntries(entries)
    expect(text).toBe('- one\n- two lines\n')
    expect(parseEntries(text)).toEqual(['one', 'two lines'])
    expect(renderEntries([])).toBe('')
  })

  it('counts content characters without bullet markup', () => {
    expect(entriesChars(['abc', 'de'])).toBe(6)
  })

  it('rejects unsafe session id path segments', () => {
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a:b', ' spaced', 'trailing.']) {
      expect(isSafeSegment(bad), bad).toBe(false)
    }
    expect(isSafeSegment('main')).toBe(true)
    expect(isSafeSegment('0f48988c-c09b-4ff2-b010-ebcc52e5b0ed')).toBe(true)
  })
})
