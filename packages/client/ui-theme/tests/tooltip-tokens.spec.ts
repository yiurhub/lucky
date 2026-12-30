/// <reference types="node" />
import { describe, expect, it } from 'vitest'
import { tokenSheets } from '@lucky/ui-theme/dsh-tokens.js'

describe('tooltip token pinning', () => {
  const css = tokenSheets().css

  it('feeds the dsh tooltip tokens from lucky surfaces in the default body rule', () => {
    expect(css).toContain('--lucky-alias-tooltip-bg: var(--lucky-alias-bg-layer-2);')
    expect(css).toContain('--dsw-alias-tooltip-bg: var(--lucky-alias-tooltip-bg);')
    expect(css).toContain('--lucky-alias-tooltip-label: var(--lucky-alias-label-primary);')
    expect(css).toContain('--dsw-alias-tooltip-label: var(--lucky-alias-tooltip-label);')
    expect(css).toContain('--lucky-alias-tooltip-key-bg: var(--lucky-alias-bg-layer-3);')
    expect(css).toContain('--dsw-alias-tooltip-key-bg: var(--lucky-alias-tooltip-key-bg);')
  })

  it('re-declares the pinned dsh tokens after dsh dark sheet so dark mode keeps the pin', () => {
    const dark = css.lastIndexOf('body[data-ds-dark-theme] {')
    expect(dark).toBeGreaterThan(css.lastIndexOf('--dsw-alias-tooltip-bg: var(--dsw-static-neutral-bluish-750)'))
    const tail = css.slice(dark)
    for (const token of ['bg', 'label', 'key-bg']) {
      expect(tail).toContain(`--dsw-alias-tooltip-${token}: var(--lucky-alias-tooltip-${token})`)
    }
  })
})
