// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const anim = vi.hoisted(() => ({
  animateIn: vi.fn(),
  animateOut: vi.fn((_el: unknown, opts: { onDone?: () => void }) => { opts.onDone?.() }),
  prefersReducedMotion: vi.fn(() => false),
}))
vi.mock('@lucky/client-runtime/utils/animations/index.js', () => anim)

const { FormModal, Field } = await import('@lucky/ui-components/form-modal/index.js')
const { ProviderIcon, monogram } = await import('@lucky/ui-components/provider-icon.js')
const { IconPicker } = await import('@lucky/ui-components/icon-picker.js')
const { InspectorSeal } = await import('@lucky/ui-components/inspector-seal.js')
const { ToastItem } = await import('@lucky/ui-components/toast.js')
const { parseDiff } = await import('@lucky/ui-components/diff.js')
const { TextInput } = await import('@lucky/ui-primitives')

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('FormModal', () => {
  it('labels the dialog, submits on click/Enter and closes through onOpenChange', () => {
    const onOpenChange = vi.fn()
    const onConfirm = vi.fn()
    render(
      <FormModal open title="新建角色" description="说明" phase="idle" onConfirm={onConfirm} onOpenChange={onOpenChange}>
        正文
      </FormModal>,
    )
    const dialog = screen.getByRole('dialog', { name: '新建角色' })
    expect(dialog.textContent).toContain('正文')
    expect(dialog.textContent).toContain('说明')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(onConfirm).toHaveBeenCalledOnce()
    fireEvent.keyDown(dialog, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('ignores Enter/Escape and blocks the close button while saving', () => {
    const onOpenChange = vi.fn()
    const onConfirm = vi.fn()
    render(
      <FormModal open title="保存角色" phase="saving" onConfirm={onConfirm} onOpenChange={onOpenChange}>
        正文
      </FormModal>,
    )
    const dialog = screen.getByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Enter' })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.click(dialog.parentElement!)
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    const close = screen.getByRole('button', { name: '关闭' }) as HTMLButtonElement
    expect(close.disabled).toBe(true)
    expect(screen.getAllByText('保存中')).toHaveLength(2)
    expect(dialog.querySelectorAll('.ui-loading-glyph')).toHaveLength(1)
    expect(dialog.querySelectorAll('[data-loading-indicator]')).toHaveLength(0)
  })

  it('supports uncontrolled defaultOpen and advancing step flows with Enter', async () => {
    const onOpenChange = vi.fn()
    const onNext = vi.fn()
    const onConfirm = vi.fn()
    render(
      <FormModal
        defaultOpen
        title="步骤"
        phase="idle"
        isLastStep={false}
        onNext={onNext}
        onConfirm={onConfirm}
        onOpenChange={onOpenChange}
      >
        正文
      </FormModal>,
    )
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    expect(onNext).toHaveBeenCalledOnce()
    expect(onConfirm).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('shows the inline error alert', () => {
    render(
      <FormModal open title="步骤" phase="error" error="网络中断" onConfirm={() => {}} onOpenChange={() => {}}>
        正文
      </FormModal>,
    )
    expect(screen.getByRole('alert').textContent).toContain('网络中断')
  })
})

describe('Field', () => {
  it('wires label, aria-describedby, invalid and required to the child control', () => {
    render(
      <Field label="名称" htmlFor="fm-name" hint="提示" error="必填" required>
        <TextInput value="" onValueChange={() => {}} />
      </Field>,
    )
    const input = screen.getByLabelText(/名称/) as HTMLInputElement
    expect(input.id).toBe('fm-name')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-required')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe('fm-name-error')
    const alert = screen.getByRole('alert')
    expect(alert.id).toBe('fm-name-error')
    expect(alert.textContent).toBe('必填')
    expect(screen.queryByText('提示')).toBeNull()
  })
})

describe('ProviderIcon', () => {
  it('derives a stable uppercase monogram', () => {
    expect(monogram('openai')).toBe('OP')
    expect(monogram('Deep Seek')).toBe('DS')
    expect(monogram('  ')).toBe('?')
  })

  it('renders image art, falls back on error and respects showFallback', () => {
    const { container, rerender } = render(
      <ProviderIcon iconUrl="https://example.test/icon.png" name="OpenAI" size={24} />,
    )
    const img = screen.getByRole('img', { name: 'OpenAI' })
    expect(img.getAttribute('src')).toBe('https://example.test/icon.png')
    fireEvent.error(img)
    expect(container.querySelector('.provider-icon-fallback')?.textContent).toBe('OP')

    rerender(<ProviderIcon name="OpenAI" showFallback={false} />)
    expect(container.firstChild).toBeNull()
  })
})

describe('IconPicker', () => {
  const icons = [
    { id: 'openai', name: 'OpenAI', iconUrl: 'data:image/png;base64,AA', defaultColor: '#000' },
    { id: 'claude', name: 'Claude', keywords: ['anthropic'] },
  ]

  it('supports uncontrolled/controlled selection, filtering and url reporting', () => {
    const onValueChange = vi.fn()
    const { rerender } = render(
      <IconPicker icons={icons} defaultValue="openai" onValueChange={onValueChange} />,
    )
    expect(screen.getByRole('option', { name: /OpenAI/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.change(screen.getByLabelText('搜索图标'), { target: { value: 'claude' } })
    expect(screen.queryByRole('option', { name: /OpenAI/ })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: /Claude/ }))
    expect(onValueChange).toHaveBeenCalledWith('claude', undefined)
    expect(screen.getByRole('option', { name: /Claude/ }).getAttribute('aria-selected')).toBe('true')

    rerender(<IconPicker icons={icons} value="openai" onValueChange={onValueChange} />)
    fireEvent.change(screen.getByLabelText('搜索图标'), { target: { value: '' } })
    expect(screen.getByRole('option', { name: /OpenAI/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('option', { name: /Claude/ }))
    expect(onValueChange).toHaveBeenLastCalledWith('claude', undefined)
    expect(screen.getByRole('option', { name: /OpenAI/ }).getAttribute('aria-selected')).toBe('true')
  })

  it('announces the loading and empty states with an adaptive skeleton grid', () => {
    render(<IconPicker icons={[]} loading onValueChange={() => {}} />)
    const status = screen.getByRole('status', { name: '正在读取本机 cc-switch 图标' })
    expect(status.getAttribute('aria-busy')).toBe('true')
    expect(status.className).toContain('icon-picker-grid')
    expect(status.querySelectorAll('.icon-picker-cell.is-skeleton').length).toBeGreaterThan(0)
    expect(screen.getByRole('searchbox', { name: '搜索图标' }).getAttribute('aria-busy')).toBe('true')

    cleanup()
    render(<IconPicker icons={[]} onValueChange={() => {}} />)
    expect(screen.getByRole('status').textContent).toContain('未检测到本机 cc-switch 图标库')
  })
})

describe('InspectorSeal', () => {
  it('gives each seal its own arc path ids', () => {
    const { container } = render(
      <>
        <InspectorSeal state="ready" topArc="TOP" bottomArc="BOT" centerStamp="READY" subNote="ok" />
        <InspectorSeal state="draft" topArc="TOP" bottomArc="BOT" centerStamp="DRAFT" subNote="wait" />
      </>,
    )
    const paths = container.querySelectorAll('path[id^="seal-top-arc-"]')
    expect(paths).toHaveLength(2)
    expect(paths[0].id).not.toBe(paths[1].id)
    const hrefs = Array.from(container.querySelectorAll('textPath')).map(tp => tp.getAttribute('href') ?? '')
    expect(new Set(hrefs).size).toBe(4)
    for (const href of hrefs) {
      expect(container.querySelector(href)).toBeTruthy()
    }
  })
})

describe('ToastItem', () => {
  it('renders error retry, progress and runs the exit animation once', () => {
    const onRetry = vi.fn()
    const onFadeOut = vi.fn()
    const onRemove = vi.fn()
    const toast = { id: 't1', text: '出错了', expiresAt: Date.now() + 1000, onRetry, progress: 0.42 }
    const view = render(
      <ToastItem toast={toast} fading={false} onFadeOut={onFadeOut} onRemove={onRemove} />,
    )
    expect(screen.getByRole('alert').textContent).toContain('出错了')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(onRetry).toHaveBeenCalledOnce()
    expect(onFadeOut).toHaveBeenCalledWith('t1')

    view.rerender(<ToastItem toast={toast} fading onFadeOut={onFadeOut} onRemove={onRemove} />)
    expect(anim.animateOut).toHaveBeenCalledOnce()
    expect(onRemove).toHaveBeenCalledWith('t1')

    view.rerender(<ToastItem toast={toast} fading onFadeOut={onFadeOut} onRemove={onRemove} />)
    expect(anim.animateOut).toHaveBeenCalledOnce()
  })
})

describe('parseDiff', () => {
  it('parses git headers and hunk counts', () => {
    const diff = [
      'diff --git a/src/x.ts b/src/x.ts',
      '--- a/src/x.ts',
      '+++ b/src/x.ts',
      '@@ -1,2 +1,2 @@',
      '-old',
      '+new',
      ' keep',
      '',
    ].join('\n')
    const info = parseDiff(diff)
    expect(info.file_name).toBe('x.ts')
    expect(info.fullPath).toBe('src/x.ts')
    expect(info.insertions).toBe(1)
    expect(info.deletions).toBe(1)
  })

  it('uses the filename hint when no header names the file', () => {
    const info = parseDiff('@@ -1 +1 @@\n-a\n+b', 'docs\\note.md')
    expect(info.file_name).toBe('note.md')
    expect(info.fullPath).toBe('docs\\note.md')
    expect(info.insertions).toBe(1)
    expect(info.deletions).toBe(1)
  })
})
