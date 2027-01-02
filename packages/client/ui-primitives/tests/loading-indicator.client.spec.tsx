// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Button, LoadingIndicator } from '@lucky/ui-primitives'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

describe('LoadingIndicator', () => {
  it('uses the primitive default size when size is omitted', () => {
    const { container } = render(<LoadingIndicator />)
    const ring = container.querySelector('[data-loading-indicator]') as HTMLElement
    expect(ring.style.getPropertyValue('--ui-loading-size')).toBe('')
  })

  it('renders a decorative ring sized by the size prop', () => {
    const { container } = render(<LoadingIndicator size={20} className="extra" />)
    const ring = container.querySelector('[data-loading-indicator]') as HTMLElement
    expect(ring.getAttribute('aria-hidden')).toBe('true')
    expect(ring.getAttribute('role')).toBeNull()
    expect(ring.className).toContain('extra')
    expect(ring.style.getPropertyValue('--ui-loading-size')).toBe('20px')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('announces itself as status when it is the only loading cue', () => {
    render(<LoadingIndicator size={12} label="加载中" />)
    const status = screen.getByRole('status', { name: '加载中' })
    expect(status.getAttribute('aria-hidden')).toBeNull()
    expect(status.getAttribute('data-loading-indicator')).not.toBeNull()
  })

  it('leaves Button loading on its own breathing glyph while keeping the label and aria-busy', () => {
    render(
      <Button variant="danger" loading>
        保存
      </Button>,
    )
    const button = screen.getByRole('button', { name: /保存/ }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.querySelector('.ui-loading-glyph')?.textContent).toBe('✶')
    expect(button.querySelector('[data-loading-indicator]')).toBeNull()
  })
})
