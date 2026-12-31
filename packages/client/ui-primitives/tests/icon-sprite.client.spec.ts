// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { installIconSprite } from '@lucky/ui-primitives/icon-sprite.js'

describe('installIconSprite', () => {
  it('mounts every dsh icon symbol with its geometry and attributes and removes it on dispose', () => {
    const dispose = installIconSprite()
    try {
      const sprite = document.querySelector('[data-dsh-icon-sprite]')
      expect(sprite).toBeTruthy()
      const symbol = sprite?.querySelector('symbol#dsw-icon-check-outline-regular')
      expect(symbol).toBeTruthy()
      expect(symbol?.getAttribute('viewBox')).toBeTruthy()
      expect(symbol?.hasAttribute('xmlns')).toBe(false)
      expect(symbol?.childNodes.length).toBeGreaterThan(0)
      expect(sprite?.querySelectorAll('symbol').length).toBeGreaterThan(50)
    } finally {
      dispose()
    }
    expect(document.querySelector('[data-dsh-icon-sprite]')).toBeNull()
  })
})
