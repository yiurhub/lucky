// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RefreshButton } from '@lucky/ui-primitives'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('RefreshButton', () => {
  it('renders a ghost icon button labelled by props and fires on click', () => {
    const onClick = vi.fn()
    render(<RefreshButton label="刷新" onClick={onClick} />)
    const button = screen.getByRole('button', { name: '刷新' })
    expect(button.getAttribute('title')).toBe('刷新')
    expect(button.className).toContain('ui-btn ghost icon-only')
    expect(button.querySelector('.ui-refresh-glyph')).toBeTruthy()
    expect(button.querySelector('.ui-refresh-glyph.is-busy')).toBeNull()
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('disables and spins the glyph while busy, using the busy label', () => {
    const onClick = vi.fn()
    render(<RefreshButton label="刷新" busyLabel="刷新中…" busy onClick={onClick} />)
    const button = screen.getByRole('button', { name: '刷新中…' }) as HTMLButtonElement
    expect(button.getAttribute('title')).toBe('刷新中…')
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.disabled).toBe(true)
    expect(button.querySelector('.ui-refresh-glyph.is-busy')).toBeTruthy()
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('falls back to the label when busyLabel is omitted and honours explicit disabled', () => {
    const onClick = vi.fn()
    const { rerender } = render(<RefreshButton label="Refresh" busy onClick={onClick} />)
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy()
    rerender(<RefreshButton label="Refresh" disabled onClick={onClick} />)
    const button = screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.querySelector('.ui-refresh-glyph.is-busy')).toBeNull()
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })
})
