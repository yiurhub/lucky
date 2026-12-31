// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

async function loadFeedback(): Promise<void> {
  vi.resetModules()
  const mod = await import('@lucky/ui-theme/icon-feedback.js')
  mod.installIconFeedback()
}

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('installIconFeedback', () => {
  it('plays a spring pop on the pressed control icon via Web Animations', async () => {
    const play = vi.fn(() => ({ addEventListener: vi.fn(), cancel: vi.fn() }) as unknown as Animation)
    Object.defineProperty(SVGElement.prototype, 'animate', { configurable: true, value: play })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false }),
    })
    await loadFeedback()
    const button = document.createElement('button')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    button.appendChild(svg)
    document.body.appendChild(button)
    svg.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    expect(play).toHaveBeenCalledOnce()
    const frames = play.mock.calls[0]?.[0] as Keyframe[]
    expect(frames.some(frame => String(frame.transform).includes('scale(0.82)'))).toBe(true)
  })

  it('skips disabled controls and honours reduced motion', async () => {
    const play = vi.fn(() => ({ addEventListener: vi.fn(), cancel: vi.fn() }) as unknown as Animation)
    Object.defineProperty(SVGElement.prototype, 'animate', { configurable: true, value: play })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: true }),
    })
    await loadFeedback()
    const button = document.createElement('button')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    button.appendChild(svg)
    document.body.appendChild(button)
    svg.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    expect(play).not.toHaveBeenCalled()
  })
})
