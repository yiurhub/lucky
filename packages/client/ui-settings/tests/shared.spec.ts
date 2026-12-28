import { describe, expect, it } from 'vitest'
import { frontmatterRows, hostOf, rowDelay, tileInitial } from '@lucky/ui-settings/tools/shared.js'

describe('ui-settings/tools/shared', () => {
  it('renders frontmatter values without crashing on undefined', () => {
    expect(frontmatterRows({ a: 'text', b: undefined, c: { x: 1 } })).toEqual([
      ['a', 'text'],
      ['b', 'undefined'],
      ['c', '{"x":1}'],
    ])
  })

  it('truncates long frontmatter values', () => {
    const long = 'x'.repeat(100)
    const rows = frontmatterRows({ notes: long })
    expect(rows[0][1]).toHaveLength(78)
    expect(rows[0][1].endsWith('…')).toBe(true)
  })

  it('extracts hostnames, initial letters and capped row delays', () => {
    expect(hostOf('https://api.example.com/v1')).toBe('api.example.com')
    expect(hostOf('not a url')).toBe('not a url')
    expect(tileInitial('  alpha')).toBe('A')
    expect(tileInitial('')).toBe('?')
    expect(rowDelay(0)).toBe('0ms')
    expect(rowDelay(20)).toBe('400ms')
  })
})
