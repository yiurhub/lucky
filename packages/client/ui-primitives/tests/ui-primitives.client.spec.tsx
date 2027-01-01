// @vitest-environment jsdom
import { createRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import {
  AdaptiveGridSkeleton,
  Badge,
  Button,
  ChipInput,
  Dropdown,
  EmptyState,
  Field,
  Modal,
  NavTabs,
  SearchableSelect,
  SearchInput,
  Slider,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
  useControllableState,
} from '@lucky/ui-primitives'
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js'

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

describe('useControllableState', () => {
  it('owns state in uncontrolled mode and reports every change', () => {
    const onChange = vi.fn()
    const { result } = renderHook(() => useControllableState<string>({ defaultValue: 'a', onChange }))
    expect(result.current[0]).toBe('a')
    act(() => { result.current[1]('b') })
    expect(result.current[0]).toBe('b')
    expect(onChange).toHaveBeenLastCalledWith('b')
    act(() => { result.current[1](prev => prev + 'c') })
    expect(result.current[0]).toBe('bc')
    expect(onChange).toHaveBeenLastCalledWith('bc')
  })

  it('follows the controlled value without mutating internal state and resets on controlled → uncontrolled', () => {
    const onChange = vi.fn()
    const { result, rerender } = renderHook(
      ({ value }: { value?: string }) => useControllableState<string>({
        value,
        defaultValue: 'default',
        onChange,
      }),
      { initialProps: { value: 'x' as string | undefined } },
    )
    expect(result.current[0]).toBe('x')
    act(() => { result.current[1]('y') })
    expect(onChange).toHaveBeenCalledWith('y')
    expect(result.current[0]).toBe('x')

    rerender({ value: 'z' })
    expect(result.current[0]).toBe('z')

    rerender({ value: undefined })
    expect(result.current[0]).toBe('default')
  })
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

  it('announces errors as alerts and loading as busy', () => {
    const { rerender } = render(<EmptyState variant="error" title="加载失败" hint="网络错误" />)
    expect(screen.getByRole('alert').className).toContain('ui-empty-error')
    rerender(<EmptyState variant="loading" title="加载中" />)
    const status = screen.getByRole('status')
    expect(status.getAttribute('aria-busy')).toBe('true')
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

  it('supports a custom item renderer, label and busy state for grid skeletons', () => {
    render(
      <AdaptiveGridSkeleton
        rowHeight={58}
        min={4}
        className="icon-picker-grid"
        itemClassName="icon-picker-cell is-skeleton"
        label="正在读取图标"
        renderItem={i => <span data-testid={`bone-${i}`} />}
      />,
    )
    const status = screen.getByRole('status', { name: '正在读取图标' })
    expect(status.getAttribute('aria-busy')).toBe('true')
    expect(status.className).toBe('icon-picker-grid')
    expect(status.querySelectorAll('.icon-picker-cell.is-skeleton')).toHaveLength(4)
    expect(screen.getByTestId('bone-0').closest('[aria-hidden="true"]')).toBeTruthy()
  })
})

describe('SearchInput', () => {
  it('supports uncontrolled and controlled values, refs, clear, loading, actions and aria', () => {
    const onValueChange = vi.fn()
    const onClear = vi.fn()
    const ref = createRef<HTMLInputElement>()
    const { container, rerender } = render(
      <SearchInput
        ref={ref}
        defaultValue="abc"
        onValueChange={onValueChange}
        onClear={onClear}
        placeholder="搜索模型"
        size="sm"
        loading
        invalid
        actions={<button type="button">管理</button>}
      />,
    )
    const input = screen.getByRole('searchbox', { name: '搜索模型' }) as HTMLInputElement
    expect(ref.current).toBe(input)
    expect(input.value).toBe('abc')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-busy')).toBe('true')
    expect(input.closest('div')?.className).toMatch(/sm/)
    expect(screen.getByRole('button', { name: '管理' })).toBeTruthy()
    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2)
    const clearBtn = screen.getByRole('button', { name: '清空搜索' })
    const manageBtn = screen.getByRole('button', { name: '管理' })
    expect(screen.getAllByRole('button').at(-1)).toBe(manageBtn)
    expect(clearBtn.compareDocumentPosition(manageBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.focus(input)
    expect(input.closest('div')?.className).toMatch(/focused/)
    fireEvent.blur(input)
    expect(input.closest('div')?.className).not.toMatch(/focused/)

    fireEvent.change(input, { target: { value: 'qwen' } })
    expect(input.value).toBe('qwen')
    expect(onValueChange).toHaveBeenCalledWith('qwen')
    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }))
    expect(input.value).toBe('')
    expect(onValueChange).toHaveBeenLastCalledWith('')
    expect(onClear).toHaveBeenCalledOnce()

    rerender(<SearchInput value="fixed" onValueChange={onValueChange} placeholder="搜索模型" />)
    const controlled = screen.getByRole('searchbox', { name: '搜索模型' }) as HTMLInputElement
    fireEvent.change(controlled, { target: { value: 'ignored' } })
    expect(controlled.value).toBe('fixed')
    expect(onValueChange).toHaveBeenLastCalledWith('ignored')
    expect(screen.queryByRole('button', { name: '清空搜索' })).toBeTruthy()
  })

  it('hides clear while disabled/readOnly and forwards key events', () => {
    const onKeyDown = vi.fn()
    const { rerender } = render(
      <SearchInput defaultValue="x" disabled onKeyDown={onKeyDown} aria-label="筛选" />,
    )
    const input = screen.getByRole('searchbox', { name: '筛选' })
    expect(screen.queryByRole('button', { name: '清空搜索' })).toBeNull()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onKeyDown).toHaveBeenCalledOnce()

    rerender(<SearchInput defaultValue="x" readOnly aria-label="筛选" />)
    expect(screen.queryByRole('button', { name: '清空搜索' })).toBeNull()
  })
})

describe('Button', () => {
  it('renders the local danger button, forwards ref and clicks', () => {
    const onClick = vi.fn()
    const ref = createRef<HTMLButtonElement>()
    render(
      <Button ref={ref} variant="danger" onClick={onClick}>
        删除
      </Button>,
    )
    const button = screen.getByRole('button', { name: '删除' })
    expect(button.className).toContain('ui-btn danger')
    expect(ref.current).toBe(button)
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('renders a loading state that blocks clicks and announces busy', () => {
    const onClick = vi.fn()
    render(
      <Button variant="danger" loading onClick={onClick}>
        保存
      </Button>,
    )
    const button = screen.getByRole('button', { name: /保存/ }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.querySelector('.ui-loading-glyph')?.textContent).toBe('✶')
    expect(button.querySelector('[data-loading-indicator]')).toBeNull()
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('maps the field size to the shared 32px in-form class on both variants', () => {
    render(
      <Button variant="danger" size="field">
        删除
      </Button>,
    )
    const danger = screen.getByRole('button', { name: '删除' })
    expect(danger.className).toContain('is-field')
    expect(danger.className).not.toContain(' lg')
    cleanup()
    render(
      <Button variant="outline" size="field">
        编辑
      </Button>,
    )
    const outline = screen.getByRole('button', { name: '编辑' })
    expect(outline.className).toContain('is-field')
    expect(outline.className).not.toContain(' lg')
  })
})

describe('Badge', () => {
  it('renders the variant class and forwards span attributes', () => {
    render(<Badge variant="outline-success" title="状态">已启用</Badge>)
    const badge = screen.getByText('已启用')
    expect(badge.className).toContain('ui-badge')
    expect(badge.className).toContain('ui-badge-outline-success')
    expect(badge.getAttribute('title')).toBe('状态')
  })

  it('adds the leading status dot and the mono / pill modifiers when asked', () => {
    const { container } = render(
      <Badge variant="accent" dot mono pill role="status">就绪</Badge>,
    )
    const badge = screen.getByRole('status')
    expect(badge.className).toContain('ui-badge-accent')
    expect(badge.className).toContain('ui-badge--mono')
    expect(badge.className).toContain('ui-badge--pill')
    const dot = container.querySelector('.ui-badge-dot')
    expect(dot?.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('TextInput', () => {
  it('supports uncontrolled and controlled usage, refs and string changes', () => {
    const onValueChange = vi.fn()
    const ref = createRef<HTMLInputElement>()
    const { rerender } = render(
      <TextInput ref={ref} defaultValue="abc" onValueChange={onValueChange} aria-label="名称" clearable />,
    )
    const input = screen.getByLabelText('名称') as HTMLInputElement
    expect(ref.current).toBe(input)
    expect(input.value).toBe('abc')
    fireEvent.change(input, { target: { value: 'xyz' } })
    expect(input.value).toBe('xyz')
    expect(onValueChange).toHaveBeenCalledWith('xyz')
    fireEvent.click(screen.getByRole('button', { name: '清空' }))
    expect(input.value).toBe('')
    expect(onValueChange).toHaveBeenLastCalledWith('')

    // Controlled: UI follows the prop even if the parent ignores the change.
    const onChange = vi.fn()
    rerender(<TextInput value="fixed" onValueChange={onChange} aria-label="名称" clearable />)
    const controlled = screen.getByLabelText('名称') as HTMLInputElement
    fireEvent.change(controlled, { target: { value: 'next' } })
    expect(controlled.value).toBe('fixed')
    expect(onChange).toHaveBeenCalledWith('next')
    fireEvent.click(screen.getByRole('button', { name: '清空' }))
    expect(onChange).toHaveBeenLastCalledWith('')
  })

  it('gates clear/reveal on disabled/readOnly, wires invalid/size/id/name and toggles password', () => {
    const { rerender, container } = render(
      <TextInput type="password" value="secret" onValueChange={() => {}} id="pw" name="pw" invalid size="sm" required />,
    )
    const input = container.querySelector('input') as HTMLInputElement
    expect(input.id).toBe('pw')
    expect(input.name).toBe('pw')
    expect(input.required).toBe(true)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.className).toContain('dsh-field--sm')
    expect(input.className).toContain('is-invalid')
    expect(input.type).toBe('password')
    fireEvent.click(screen.getByRole('button', { name: '显示密码' }))
    expect(input.type).toBe('text')
    fireEvent.click(screen.getByRole('button', { name: '隐藏密码' }))
    expect(input.type).toBe('password')

    rerender(<TextInput value="abc" clearable disabled onValueChange={() => {}} aria-label="名称" />)
    expect(screen.queryByRole('button', { name: '清空' })).toBeNull()
    rerender(<TextInput value="abc" clearable readOnly onValueChange={() => {}} aria-label="名称" />)
    expect(screen.queryByRole('button', { name: '清空' })).toBeNull()
  })

  it('keeps clear and reveal side by side on a clearable password field', () => {
    const onValueChange = vi.fn()
    render(
      <TextInput type="password" value="secret" clearable onValueChange={onValueChange} aria-label="密钥" />,
    )
    const input = screen.getByLabelText('密钥') as HTMLInputElement
    expect(input.className).toContain('dsh-field--double-action')
    fireEvent.click(screen.getByRole('button', { name: '显示密码' }))
    expect(input.type).toBe('text')
    expect(screen.getByRole('button', { name: '清空' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '清空' }))
    expect(onValueChange).toHaveBeenLastCalledWith('')
  })
})

describe('TextArea', () => {
  it('forwards its ref and supports controlled/uncontrolled values', () => {
    const onValueChange = vi.fn()
    const ref = createRef<HTMLTextAreaElement>()
    render(<TextArea ref={ref} defaultValue="hi" onValueChange={onValueChange} aria-label="备注" invalid />)
    const textarea = screen.getByLabelText('备注') as HTMLTextAreaElement
    expect(ref.current).toBe(textarea)
    expect(textarea.value).toBe('hi')
    expect(textarea.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(textarea, { target: { value: 'yo' } })
    expect(textarea.value).toBe('yo')
    expect(onValueChange).toHaveBeenCalledWith('yo')
  })
})

describe('Toggle', () => {
  it('supports checked/defaultChecked, ref, onCheckedChange and native attrs', () => {
    const onCheckedChange = vi.fn()
    const ref = createRef<HTMLInputElement>()
    const { rerender } = render(
      <Toggle ref={ref} label="启用" defaultChecked={false} onCheckedChange={onCheckedChange} id="t" name="t" required size="sm" />,
    )
    const input = screen.getByRole('switch') as HTMLInputElement
    expect(ref.current).toBe(input)
    expect(input.id).toBe('t')
    expect(input.name).toBe('t')
    expect(input.required).toBe(true)
    expect(input.checked).toBe(false)
    expect(input.closest('label')?.className).toContain('is-sm')
    fireEvent.click(input)
    expect(input.checked).toBe(true)
    expect(onCheckedChange).toHaveBeenCalledWith(true)

    rerender(<Toggle label="启用" checked={false} onCheckedChange={onCheckedChange} />)
    const controlled = screen.getByRole('switch') as HTMLInputElement
    fireEvent.click(controlled)
    expect(controlled.checked).toBe(false)
    expect(onCheckedChange).toHaveBeenLastCalledWith(true)
  })
})

describe('Slider', () => {
  it('supports uncontrolled/controlled values, ref and formatted aria-valuetext', () => {
    const onChange = vi.fn()
    const ref = createRef<HTMLInputElement>()
    render(
      <Slider
        ref={ref}
        defaultValue={50}
        min={0}
        max={100}
        step={5}
        format={v => `${v}%`}
        onValueChange={onChange}
        aria-label="音量"
      />,
    )
    const slider = screen.getByRole('slider', { name: '音量' }) as HTMLInputElement
    expect(ref.current).toBe(slider)
    expect(slider.value).toBe('50')
    expect(slider.getAttribute('aria-valuetext')).toBe('50%')
    fireEvent.change(slider, { target: { value: '75' } })
    expect(slider.value).toBe('75')
    expect(onChange).toHaveBeenCalledWith(75)
  })
})

describe('ChipInput', () => {
  it('commits on Enter/comma/blur, ignores IME composition and removes on Backspace', () => {
    const onValueChange = vi.fn()
    render(<ChipInput defaultValues={['a']} onValueChange={onValueChange} hint="继续输入" />)
    const input = screen.getByRole('textbox') as HTMLInputElement

    fireEvent.change(input, { target: { value: 'beta' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onValueChange).toHaveBeenLastCalledWith(['a', 'beta'])
    expect(screen.getByText('beta')).toBeTruthy()

    onValueChange.mockClear()
    fireEvent.change(input, { target: { value: 'gamma' } })
    const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(composing, 'isComposing', { value: true })
    fireEvent(input, composing)
    expect(onValueChange).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: ',' })
    expect(onValueChange).toHaveBeenLastCalledWith(['a', 'beta', 'gamma'])

    const backspace = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
    fireEvent(input, backspace)
    expect(onValueChange).toHaveBeenLastCalledWith(['a', 'beta'])

    fireEvent.change(input, { target: { value: 'delta' } })
    fireEvent.blur(input)
    expect(onValueChange).toHaveBeenLastCalledWith(['a', 'beta', 'delta'])
  })

  it('supports controlled values, refs, disabled, names and pending draft on unmount', () => {
    const onValueChange = vi.fn()
    const ref = createRef<HTMLInputElement>()
    const view = render(
      <ChipInput ref={ref} defaultValues={['a']} name="tags" id="tags" onValueChange={onValueChange} />,
    )
    const input = screen.getByRole('textbox') as HTMLInputElement
    expect(ref.current).toBe(input)
    expect(input.id).toBe('tags')
    expect(view.container.querySelector('input[type="hidden"][name="tags"]')?.getAttribute('value')).toBe('a')
    fireEvent.change(input, { target: { value: 'draft' } })
    view.unmount()
    expect(onValueChange).toHaveBeenCalledWith(['a', 'draft'])

    const controlled = render(
      <ChipInput values={['fixed']} onValueChange={onValueChange} invalid required />,
    )
    const input2 = controlled.getByRole('textbox') as HTMLInputElement
    fireEvent.change(input2, { target: { value: 'nope' } })
    fireEvent.keyDown(input2, { key: 'Enter' })
    expect(controlled.getAllByText('fixed')).toHaveLength(1)
    expect(controlled.queryByText('nope')).toBeNull()
    expect(input2.getAttribute('aria-invalid')).toBe('true')
    expect(input2.required).toBe(false)
  })

  it('renders read-only chips without an input or remove buttons', () => {
    const { rerender } = render(<ChipInput values={['a', 'b']} onValueChange={() => {}} readOnly />)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('a')).toBeTruthy()

    rerender(<ChipInput values={['a']} onValueChange={() => {}} disabled />)
    expect((screen.getByRole('textbox') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '移除 a' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Modal', () => {
  it('renders an open dialog through the body portal and confirms or dismisses', () => {
    const onOpenChange = vi.fn()
    const onConfirm = vi.fn()
    render(
      <Modal
        open
        title="确认删除"
        confirmLabel="删除"
        confirmVariant="danger"
        onOpenChange={onOpenChange}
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
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('renders nothing while closed and supports uncontrolled defaultOpen', async () => {
    const view = render(
      <Modal open={false} title="隐藏" onOpenChange={() => {}} onConfirm={() => {}}>
        正文
      </Modal>,
    )
    expect(view.container.firstChild).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()

    const onOpenChange = vi.fn()
    const { container } = render(
      <Modal defaultOpen title="默认打开" onOpenChange={onOpenChange} onConfirm={() => {}}>
        <input aria-label="字段" />
      </Modal>,
    )
    expect(container.firstChild).toBeNull()
    expect(screen.getByRole('dialog', { name: '默认打开' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('labels the dialog with its title, description, traps Tab focus, locks scroll and restores focus', () => {
    const trigger = document.createElement('button')
    trigger.textContent = '打开'
    document.body.append(trigger)
    trigger.focus()
    const view = render(
      <Modal open title="确认操作" description="说明文字" onOpenChange={() => {}} onConfirm={() => {}}>
        <input aria-label="名字" />
        <button type="button">中间</button>
      </Modal>,
    )
    const dialog = screen.getByRole('dialog', { name: '确认操作' })
    expect(dialog.textContent).toContain('说明文字')
    expect(document.activeElement).toBe(dialog)
    expect(document.body.style.overflow).toBe('hidden')

    const closeBtn = screen.getByRole('button', { name: '关闭' })
    const confirmBtn = screen.getByRole('button', { name: '确认' })
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(document.activeElement).toBe(closeBtn)

    confirmBtn.focus()
    fireEvent.keyDown(confirmBtn, { key: 'Tab' })
    expect(document.activeElement).toBe(closeBtn)

    fireEvent.keyDown(closeBtn, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(confirmBtn)

    view.rerender(<Modal open={false} title="确认操作" onOpenChange={() => {}} onConfirm={() => {}}>正文</Modal>)
    expect(document.activeElement).toBe(trigger)
  })

  it('supports confirmLoading/confirmDisabled and only lets the top modal handle Escape', () => {
    const onConfirm = vi.fn()
    const outerClose = vi.fn()
    const innerClose = vi.fn()
    const { rerender } = render(
      <Modal open title="外层" onOpenChange={outerClose} onConfirm={onConfirm} confirmLoading>
        外层正文
      </Modal>,
    )
    const confirm = screen.getByRole('button', { name: /确认/ }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    expect(confirm.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(confirm)
    expect(onConfirm).not.toHaveBeenCalled()

    rerender(
      <>
        <Modal open title="外层" onOpenChange={outerClose} onConfirm={onConfirm} confirmDisabled>
          外层正文
        </Modal>
        <Modal open title="内层" onOpenChange={innerClose} onConfirm={() => {}}>
          内层正文
        </Modal>
      </>,
    )
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(innerClose).toHaveBeenCalledWith(false)
    expect(outerClose).not.toHaveBeenCalled()
  })

  it('does not confirm when Enter is consumed by a nested dropdown or IME composition', () => {
    const onOpenChange = vi.fn()
    const onConfirm = vi.fn()
    const onValueChange = vi.fn()
    render(
      <Modal open title="选择" onOpenChange={onOpenChange} onConfirm={onConfirm}>
        <Dropdown
          items={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }]}
          onValueChange={onValueChange}
          searchable
          searchPlaceholder="搜索项…"
        />
      </Modal>,
    )
    const combo = screen.getByRole('combobox')
    fireEvent.focus(combo)
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(combo.getAttribute('placeholder')).toBe('搜索项…')
    expect(combo.getAttribute('aria-expanded')).toBe('true')

    fireEvent.keyDown(combo, { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onValueChange).toHaveBeenCalledWith('a')

    fireEvent.keyDown(combo, { key: 'ArrowDown' })
    fireEvent.keyDown(combo, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()

    const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(composing, 'isComposing', { value: true })
    fireEvent(screen.getByRole('dialog'), composing)
    expect(onConfirm).not.toHaveBeenCalled()
  })
})

describe('Dropdown', () => {
  it('supports uncontrolled single selection, keyboard nav and combobox aria wiring', () => {
    const onValueChange = vi.fn()
    render(
      <Dropdown
        items={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }, { value: 'c', label: '丙' }]}
        onValueChange={onValueChange}
        searchable
        searchPlaceholder="搜索选项…"
        label="选项"
        id="dd"
        name="choice"
        invalid
        required
      />,
    )
    const combo = screen.getByRole('combobox', { name: '选项' })
    expect(combo.id).toBe('dd')
    expect(combo.getAttribute('aria-invalid')).toBe('true')
    expect(combo.getAttribute('aria-required')).toBe('true')
    fireEvent.focus(combo)
    expect(combo.getAttribute('placeholder')).toBe('搜索选项…')
    const listbox = screen.getByRole('listbox', { name: '选项' })
    expect(combo.getAttribute('aria-controls')).toBe(listbox.id)
    expect(combo.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: '甲' }).id)

    fireEvent.keyDown(combo, { key: 'ArrowDown' })
    expect(combo.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: '乙' }).id)
    fireEvent.keyDown(combo, { key: 'Enter' })
    expect(onValueChange).toHaveBeenCalledWith('b')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect((combo as HTMLInputElement).value).toBe('乙')
    expect(document.body.querySelector('input[type="hidden"][name="choice"]')?.getAttribute('value')).toBe('b')
  })

  it('follows controlled values, open state and size/variant props', () => {
    const onValueChange = vi.fn()
    const onOpenChange = vi.fn()
    const { rerender, container } = render(
      <Dropdown
        value="a"
        items={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }]}
        onValueChange={onValueChange}
        open
        onOpenChange={onOpenChange}
        size="sm"
        variant="field"
      />,
    )
    expect(container.querySelector('.ui-dropdown')?.className).toContain('is-compact')
    expect(container.querySelector('.ui-dropdown')?.className).toContain('is-field')
    fireEvent.click(screen.getByRole('option', { name: '乙' }))
    expect(onValueChange).toHaveBeenCalledWith('b')
    expect(screen.getByRole('listbox')).toBeTruthy() // controlled open stays true
    const trigger = screen.getByRole('button', { name: '甲' })
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.getByRole('listbox')).toBeTruthy()

    rerender(
      <Dropdown
        value="a"
        items={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }]}
        onValueChange={onValueChange}
        open={false}
        onOpenChange={onOpenChange}
        disabled
      />,
    )
    expect(screen.queryByRole('listbox')).toBeNull()
    expect((screen.getByRole('button', { name: '甲' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('supports uncontrolled/controlled multi values, tag removal, allowCustom and outside click', () => {
    const onValuesChange = vi.fn()
    const { container } = render(
      <Dropdown
        items={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }]}
        multi
        defaultValues={['a']}
        onValuesChange={onValuesChange}
        searchable
        allowCustom
        size="sm"
        variant="field"
      />,
    )
    const tagLabels = (): string[] =>
      Array.from(container.querySelectorAll('.ui-dropdown-tag .ui-dropdown-tag-label')).map(el => el.textContent ?? '')
    const remove = screen.getByRole('button', { name: '移除 甲' })
    fireEvent.click(remove)
    expect(onValuesChange).toHaveBeenLastCalledWith([])
    expect(tagLabels()).toEqual([])

    const combo = screen.getByRole('combobox')
    fireEvent.focus(combo)
    expect(screen.getByRole('listbox').getAttribute('aria-multiselectable')).toBe('true')
    fireEvent.click(screen.getByRole('option', { name: '乙' }))
    expect(onValuesChange).toHaveBeenLastCalledWith(['b'])
    expect(tagLabels()).toEqual(['乙'])

    fireEvent.change(combo, { target: { value: 'custom' } })
    fireEvent.keyDown(combo, { key: 'Enter' })
    expect(onValuesChange).toHaveBeenLastCalledWith(['b', 'custom'])
    expect(tagLabels()).toEqual(['乙', 'custom'])

    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('lets single searchable dropdowns add a custom value and does not reopen on refocus', async () => {
    const onValueChange = vi.fn()
    render(
      <Dropdown
        items={[{ value: 'a', label: '甲' }]}
        value=""
        onValueChange={onValueChange}
        searchable
        allowCustom
      />,
    )
    const combo = screen.getByRole('combobox')
    fireEvent.change(combo, { target: { value: 'custom' } })
    fireEvent.keyDown(combo, { key: 'Enter' })
    expect(onValueChange).toHaveBeenLastCalledWith('custom')
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())

    fireEvent.focus(combo)
    expect(screen.getByRole('listbox')).toBeTruthy()
    combo.blur()
    fireEvent.click(screen.getByRole('option', { name: '甲' }))
    expect(onValueChange).toHaveBeenLastCalledWith('a')
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('keeps a single picked row when the button trigger opens and toggles the panel', () => {
    render(
      <Dropdown
        items={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }, { value: 'c', label: '丙' }]}
        defaultValue="b"
      />,
    )
    const trigger = screen.getByRole('button', { name: '乙' })
    fireEvent.click(trigger)
    const options = screen.getAllByRole('option')
    expect(options[1]?.className).toContain('is-active')
    expect(options[1]?.className).toContain('is-highlight')
    expect(document.querySelectorAll('.ui-dropdown-item.is-highlight')).toHaveLength(1)
    fireEvent.click(trigger)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('seeds the highlight on the selected row for a controlled open panel', () => {
    render(
      <Dropdown
        items={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }, { value: 'c', label: '丙' }]}
        value="c"
        open
        onOpenChange={() => {}}
      />,
    )
    const options = screen.getAllByRole('option')
    expect(options[2]?.className).toContain('is-active')
    expect(options[2]?.className).toContain('is-highlight')
    expect(document.querySelectorAll('.ui-dropdown-item.is-highlight')).toHaveLength(1)
  })

  it('drops the hover highlight back to the selected row on mouse leave', () => {
    render(
      <Dropdown
        items={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }, { value: 'c', label: '丙' }]}
        defaultValue="b"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '乙' }))
    const options = screen.getAllByRole('option')
    fireEvent.mouseEnter(options[2]!)
    expect(options[2]?.className).toContain('is-highlight')
    fireEvent.mouseLeave(options[2]!)
    expect(options[2]?.className).not.toContain('is-highlight')
    expect(options[1]?.className).toContain('is-active')
    expect(options[1]?.className).toContain('is-highlight')
    expect(document.querySelectorAll('.ui-dropdown-item.is-highlight')).toHaveLength(1)
  })

  it('clears the multi hover highlight on mouse leave and opens without an active row', () => {
    render(
      <Dropdown
        items={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }, { value: 'c', label: '丙' }]}
        multi
        defaultValues={['a']}
      />,
    )
    const trigger = screen.getByRole('combobox')
    fireEvent.click(trigger)
    expect(document.querySelectorAll('.ui-dropdown-item.is-highlight')).toHaveLength(0)
    const options = screen.getAllByRole('option')
    fireEvent.mouseEnter(options[2]!)
    expect(options[2]?.className).toContain('is-highlight')
    fireEvent.mouseLeave(options[2]!)
    expect(options[2]?.className).not.toContain('is-highlight')
    expect(document.querySelectorAll('.ui-dropdown-item.is-highlight')).toHaveLength(0)
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[0]?.className).toContain('is-highlight')
  })

  it('keeps controlled multi values fixed when the parent ignores changes', () => {
    const onValuesChange = vi.fn()
    render(
      <Dropdown
        items={[{ value: 'a', label: '甲' }]}
        multi
        values={['a']}
        onValuesChange={onValuesChange}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '移除 甲' }))
    expect(onValuesChange).toHaveBeenCalledWith([])
    expect(screen.getByText('甲')).toBeTruthy()
  })
})

describe('SearchableSelect', () => {
  const OPTIONS = [
    { id: 'a', label: '甲', disabled: true },
    { id: 'b', label: '乙' },
    { id: 'c', label: '丙' },
  ]

  it('skips disabled options on keyboard navigation and closes on outside click', () => {
    const onValueChange = vi.fn()
    render(
      <SearchableSelect triggerLabel="添加" options={OPTIONS} onValueChange={onValueChange} />,
    )
    const trigger = screen.getByRole('button', { name: /添加/ })
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const search = screen.getByPlaceholderText('搜索…')

    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onValueChange).not.toHaveBeenCalled()

    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onValueChange).toHaveBeenCalledWith('b')
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.click(trigger)
    expect(screen.getByRole('listbox')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('supports controlled/uncontrolled value and open, loading, filters and Escape focus return', async () => {
    const onValueChange = vi.fn()
    const { rerender } = render(
      <SearchableSelect triggerLabel="添加" options={OPTIONS} defaultValue="b" onValueChange={onValueChange} loading size="sm" />,
    )
    expect(screen.getByRole('button', { name: /添加/ }).className).toContain('ss-trigger')
    const trigger = screen.getByRole('button', { name: /添加/ })
    fireEvent.click(trigger)
    expect(screen.getByText('加载中')).toBeTruthy()
    expect(document.querySelector('[data-loading-indicator]')).toBeTruthy()
    rerender(<SearchableSelect triggerLabel="添加" options={OPTIONS} defaultValue="b" onValueChange={onValueChange} />)
    expect(screen.getByRole('option', { name: /乙/ }).getAttribute('aria-selected')).toBe('true')
    const search = screen.getByPlaceholderText('搜索…') as HTMLInputElement
    fireEvent.change(search, { target: { value: '丙' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })

    rerender(<SearchableSelect triggerLabel="添加" options={OPTIONS} value={null} onValueChange={onValueChange} open />)
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(screen.getByRole('option', { name: /丙/ })).toBeTruthy()
  })
})

describe('Tabs and NavTabs', () => {
  it('supports controlled and uncontrolled selection with arrow/Home/End navigation', () => {
    const onValueChange = vi.fn()
    const { rerender } = render(
      <Tabs
        items={[{ value: 'x', label: 'X' }, { value: 'y', label: 'Y', disabled: true }, { value: 'z', label: 'Z' }]}
        defaultValue="x"
        onValueChange={onValueChange}
      />,
    )
    const first = screen.getByRole('tab', { name: 'X' })
    expect(first.getAttribute('aria-selected')).toBe('true')
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(onValueChange).toHaveBeenLastCalledWith('z')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Z' }))
    expect(screen.getByRole('tab', { name: 'Z' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Y' }).hasAttribute('disabled')).toBe(true)

    fireEvent.keyDown(screen.getByRole('tab', { name: 'Z' }), { key: 'Home' })
    expect(onValueChange).toHaveBeenLastCalledWith('x')
    expect(document.activeElement).toBe(first)

    rerender(
      <Tabs
        items={[{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }]}
        value="x"
        onValueChange={onValueChange}
      />,
    )
    fireEvent.click(screen.getByRole('tab', { name: 'Y' }))
    expect(onValueChange).toHaveBeenLastCalledWith('y')
    expect(screen.getByRole('tab', { name: 'X' }).getAttribute('aria-selected')).toBe('true')
  })

  it('exposes capsule variant and density on the shared tab bar', () => {
    const { container, rerender } = render(
      <Tabs
        variant="capsule"
        size="sm"
        className="config-tabs"
        itemClassName="config-tab-item"
        items={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]}
        defaultValue="a"
      />,
    )
    const list = container.querySelector('[role="tablist"]')
    expect(list?.className).toContain('ui-tabs--capsule')
    expect(list?.className).toContain('ui-tabs--sm')
    expect(list?.className).toContain('config-tabs')
    expect(list?.querySelectorAll('.ui-tab.config-tab-item')).toHaveLength(2)

    rerender(
      <Tabs
        variant="capsule"
        size="md"
        items={[{ value: 'a', label: 'A' }]}
        defaultValue="a"
      />,
    )
    const mdList = container.querySelector('[role="tablist"]')
    expect(mdList?.className).toContain('ui-tabs--md')
    expect(mdList?.className).not.toContain('ui-tabs--sm')
  })

  it('supports NavTabs uncontrolled null and keyboard walk', () => {
    const onValueChange = vi.fn()
    const { rerender } = render(
      <NavTabs
        items={[{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }]}
        defaultValue={null}
        onValueChange={onValueChange}
      />,
    )
    expect(screen.getAllByRole('tab').every(tab => tab.getAttribute('aria-selected') === 'false')).toBe(true)
    const first = screen.getByRole('tab', { name: 'X' })
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowLeft' })
    expect(onValueChange).toHaveBeenLastCalledWith('y')
    expect(screen.getByRole('tab', { name: 'Y' }).getAttribute('aria-selected')).toBe('true')

    rerender(
      <NavTabs
        items={[{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }]}
        value="x"
        onValueChange={onValueChange}
      />,
    )
    fireEvent.click(screen.getByRole('tab', { name: 'Y' }))
    expect(onValueChange).toHaveBeenLastCalledWith('y')
    expect(screen.getByRole('tab', { name: 'X' }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('Field', () => {
  it('wires label, description, required and error to a single child control', () => {
    const { container } = render(
      <Field label="名称" htmlFor="name" hint="提示" required error="必填" disabled>
        <TextInput onValueChange={() => {}} />
      </Field>,
    )
    const input = screen.getByLabelText(/名称/) as HTMLInputElement
    expect(input.id).toBe('name')
    expect(input.required).toBe(false)
    expect(input.getAttribute('aria-required')).toBe('true')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe('name-error')
    const alert = screen.getByRole('alert')
    expect(alert.id).toBe('name-error')
    expect(alert.textContent).toBe('必填')
    expect(screen.queryByText('提示')).toBeNull()
    expect(container.querySelector('.ui-field')?.className).toContain('is-invalid')
    expect(container.querySelector('.ui-field')?.className).toContain('is-disabled')
  })

  it('renders a span label for composite children without cloning them', () => {
    render(
      <Field label="组合" hint="说明">
        <div data-testid="composite" />
      </Field>,
    )
    expect(screen.getByTestId('composite').getAttribute('id')).toBeNull()
    expect(screen.getByText('说明').id.endsWith('-hint')).toBe(true)
  })
})

describe('CodeEditor', () => {
  it('renders controlled and uncontrolled values through the shared language shell', async () => {
    const { container, rerender } = render(<CodeEditor defaultValue="hello" language="markdown" />)
    expect(container.querySelector('.ui-code-editor')?.getAttribute('data-language')).toBe('markdown')
    await waitFor(() => {
      expect(container.querySelector('.cm-content')?.textContent).toContain('hello')
    })
    rerender(<CodeEditor value="fixed" onValueChange={() => {}} language="json" />)
    expect(container.querySelector('.ui-code-editor')?.getAttribute('data-language')).toBe('json')
    await waitFor(() => {
      expect(container.querySelector('.cm-content')?.textContent).toContain('fixed')
    })
  })
})

describe('Field state helper component', () => {
  it('keeps uncontrolled controls in sync through React state', () => {
    function Harness(): React.JSX.Element {
      const [text, setText] = useState('')
      return <TextInput value={text} onValueChange={setText} aria-label="同步" />
    }
    render(<Harness />)
    const input = screen.getByLabelText('同步') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'ok' } })
    expect(input.value).toBe('ok')
  })
})
