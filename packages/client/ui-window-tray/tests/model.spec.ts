import { describe, expect, it, vi } from 'vitest'
import { buildTrayModel, mergeTrayConfig } from '@lucky/ui-window-tray/model.js'
import type { TrayItem, TrayMenuContext } from '@lucky/client-runtime/plugins/host.js'
import type { RegisteredEntry } from '@lucky/client-runtime/plugins/registry.js'

function ctx(petVisible: boolean): TrayMenuContext {
  return { petVisible, isVisible: name => (name === 'pet' ? petVisible : false) }
}

function entry(id: string, value: TrayItem): RegisteredEntry<TrayItem> {
  return { id, order: 0, priority: 0, value }
}

describe('tray menu model', () => {
  it('groups rows, orders sections by their lowest row and draws dividers via sections', () => {
    const sections = buildTrayModel({
      clientItems: [
        entry('core:pet', { label: '显示宠物', group: 'windows', order: 10 }),
        entry('core:console', { label: '控制台', group: 'windows', order: 20 }),
        entry('core:exit', { label: '退出', group: 'system', order: 1000 }),
      ],
      hostItems: [
        { id: 'p:hello', label: 'Hello' },
      ],
      context: ctx(false),
    })
    expect(sections.map(s => s.id)).toEqual(['windows', 'plugins', 'system'])
    expect(sections[0]?.rows.map(r => r.label)).toEqual(['显示宠物', '控制台'])
    expect(sections[1]?.rows.map(r => r.label)).toEqual(['Hello'])
  })

  it('hides the live2d row while the pet is visible and shows it otherwise', () => {
    const items = [entry('core:pet', {
      label: '显示宠物',
      group: 'windows',
      visible: c => !c.petVisible,
    })]
    expect(buildTrayModel({ clientItems: items, hostItems: [], context: ctx(true) })).toEqual([])
    const shown = buildTrayModel({ clientItems: items, hostItems: [], context: ctx(false) })
    expect(shown[0]?.rows.map(r => r.id)).toEqual(['core:pet'])
  })

  it('resolves level-2 children (labels, visibility, host click round-trip)', async () => {
    const onHostClick = vi.fn()
    const run = vi.fn()
    const ClientIcon = (): null => null
    const sections = buildTrayModel({
      clientItems: [entry('p:client', {
        label: 'Client',
        icon: ClientIcon,
        children: [
          { label: 'Hidden', visible: () => false },
          { label: 'Second', order: 20, run },
          { label: 'First', order: 10, type: 'checkbox', checked: true },
        ],
      })],
      hostItems: [{
        id: 'p:host',
        label: 'Host',
        children: [
          { id: 'p:host:b', label: 'B', order: 20 },
          { id: 'p:host:a', label: 'A', order: 10 },
        ],
      }],
      context: ctx(false),
      hostClick: onHostClick,
    })
    const [client, host] = sections[0]?.rows ?? []
    expect(client?.icon).toBe(ClientIcon)
    expect(host?.iconName).toBeUndefined()
    expect(client?.children.map(c => c.label)).toEqual(['First', 'Second'])
    expect(client?.children[0]).toMatchObject({ kind: 'checkbox', checked: true })
    await client?.children[1]?.run?.()
    expect(run).toHaveBeenCalledOnce()
    expect(host?.children.map(c => c.id)).toEqual(['p:host:a', 'p:host:b'])
    await host?.children[0]?.run?.()
    expect(onHostClick).toHaveBeenCalledWith('p:host:a')
    expect(host?.run).toBeUndefined()
  })

  it('trims leading/trailing and collapses adjacent separators within a group', () => {
    const sections = buildTrayModel({
      clientItems: [
        entry('p:s1', { label: '', type: 'separator' }),
        entry('p:a', { label: 'A' }),
        entry('p:sep', { label: '', type: 'separator' }),
        entry('p:b', { label: 'B', order: 20 }),
        entry('p:sep2', { label: '', type: 'separator', order: 30 }),
      ],
      hostItems: [{ id: 'p:s2', label: '', type: 'separator', order: 5 }],
      context: ctx(false),
    })
    expect(sections[0]?.rows.map(r => r.kind)).toEqual(['item', 'separator', 'item'])
  })

  it('merges menu configs with clamping and later-wins semantics', () => {
    expect(mergeTrayConfig([{}, { width: 260 }, { scale: 1.2 }, { width: 9999 }])).toEqual({ width: 480, scale: 1.2 })
    expect(mergeTrayConfig([{ scale: 0.1 }])).toEqual({ scale: 0.75 })
  })
})
