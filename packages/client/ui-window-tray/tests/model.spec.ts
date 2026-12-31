import { describe, expect, it } from 'vitest'
import { buildTrayModel, mergeTrayConfig } from '@lucky/ui-window-tray/model.js'
import type { TrayItem, TrayMenuContext } from '@lucky/client-runtime/plugins/host.js'
import type { RegisteredEntry } from '@lucky/client-runtime/plugins/registry.js'

function ctx(petVisible: boolean, petAvailable = petVisible): TrayMenuContext {
  return { petVisible, petAvailable, isVisible: name => (name === 'pet' ? petVisible : false) }
}

function entry(id: string, value: TrayItem): RegisteredEntry<TrayItem> {
  return { id, order: 0, priority: 0, value }
}

describe('tray menu model', () => {
  it('groups rows, orders sections by their lowest row and keeps host rows', () => {
    const sections = buildTrayModel({
      clientItems: [
        entry('core:pet', { label: '显示宠物', group: 'windows', order: 10 }),
        entry('core:console', { label: '控制台', group: 'windows', order: 20 }),
        entry('core:exit', { label: '退出', group: 'system', order: 1000 }),
      ],
      hostItems: [
        { id: 'p:hello', label: 'Hello', icon: 'sparkles' },
      ],
      context: ctx(false),
    })
    expect(sections.map(s => s.id)).toEqual(['windows', 'plugins', 'system'])
    expect(sections[0]?.rows.map(r => r.label)).toEqual(['显示宠物', '控制台'])
    expect(sections[1]?.rows[0]).toMatchObject({ label: 'Hello', iconName: 'sparkles' })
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

  it('passes the shell pet-availability field through to row predicates', () => {
    const items = [entry('core:pet', {
      label: '显示角色',
      group: 'windows',
      visible: c => (c as TrayMenuContext & { readonly petAvailable?: boolean }).petAvailable === true,
    })]
    const available = { ...ctx(false), petAvailable: true }
    expect(buildTrayModel({ clientItems: items, hostItems: [], context: available })[0]?.rows.map(r => r.id))
      .toEqual(['core:pet'])
    expect(buildTrayModel({ clientItems: items, hostItems: [], context: ctx(false) })).toEqual([])
  })

  it('carries icon and level-2 panel components through unchanged', () => {
    const ClientIcon = (): null => null
    const Panel = (): null => null
    const sections = buildTrayModel({
      clientItems: [entry('p:client', { label: 'Client', icon: ClientIcon, panel: Panel })],
      hostItems: [],
      context: ctx(false),
    })
    const row = sections[0]?.rows[0]
    expect(row?.icon).toBe(ClientIcon)
    expect(row?.panel).toBe(Panel)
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
