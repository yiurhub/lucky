import { describe, expect, it } from 'vitest'
import { tokenSheets } from '../src/dsh-tokens.js'

describe('tokenSheets', () => {
  it('pins the lucky corner-shape token over dsh superellipse', () => {
    const { css } = tokenSheets()
    expect(css).toContain('--lucky-corner-shape: round;')
    expect(css).toContain('--dsw-corner-shape: var(--lucky-corner-shape);')
  })
})
