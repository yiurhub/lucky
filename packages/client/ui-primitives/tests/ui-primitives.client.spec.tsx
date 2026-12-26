// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AdaptiveGridSkeleton, Button, EmptyState, Modal } from '@lucky/ui-primitives'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

describe('EmptyState', () => {
  it('renders title, hint and a focusable action button', () => {
    const onClick = vi.fn()
    render(
      <EmptyState
        variant="empty"
        title="还没有内容"
        hint="先添加一条"
        action={{ label: '重试', onClick }}
      />,
    )
    const status = screen.getByRole('status')
    expect(status.className).toContain('ui-empty-empty')
    expect(screen.getByText('还没有内容')).toBeTruthy()
    expect(screen.getByText('先添加一条')).toBeTruthy()
    const action = screen.getByRole('button', { name: '重试' })
    action.focus()
    expect(document.activeElement).toBe(action)
    fireEvent.click(action)
    expect(onClick).toHaveBeenCalledOnce()
  })
})

describe('AdaptiveGridSkeleton', () => {
  it('renders neutral is-skeleton bones without inline hue variables', () => {
    render(
      <AdaptiveGridSkeleton
        rowHeight={73}
        className="voice-grid"
        itemClassName="voice-card is-skeleton"
      />,
    )
    const status = screen.getByRole('status', { name: '加载中' })
    const bones = status.querySelectorAll('.voice-card.is-skeleton')
    expect(bones).toHaveLength(2)
    for (const bone of bones) {
      const style = bone.getAttribute('style') ?? ''
      expect(bone.getAttribute('aria-hidden')).toBe('true')
      expect(style).not.toContain('--i')
      expect(style).not.toContain('hue')
    }
    expect(status.querySelector('.sk-line--head')).toBeTruthy()
  })
})

describe('Button', () => {
  it('renders the local danger button and forwards clicks', () => {
    const onClick = vi.fn()
    render(
      <Button variant="danger" onClick={onClick}>
        删除
      </Button>,
    )
    const button = screen.getByRole('button', { name: '删除' })
    expect(button.className).toContain('ui-btn danger')
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledOnce()
  })
})

describe('Modal', () => {
  it('renders an open dialog through the body portal and confirms or dismisses', () => {
    const onClose = vi.fn()
    const onConfirm = vi.fn()
    render(
      <Modal
        open
        title="确认删除"
        confirmLabel="删除"
        confirmVariant="danger"
        onClose={onClose}
        onConfirm={onConfirm}
      >
        正文
      </Modal>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.parentElement?.className).toContain('ui-modal-backdrop')
    expect(dialog.textContent).toContain('确认删除')
    expect(dialog.textContent).toContain('正文')
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(onConfirm).toHaveBeenCalledOnce()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('renders nothing while closed', () => {
    const view = render(
      <Modal open={false} title="隐藏" onClose={() => {}} onConfirm={() => {}}>
        正文
      </Modal>,
    )
    expect(view.container.firstChild).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
