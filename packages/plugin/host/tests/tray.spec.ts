import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearTrayItems,
  invokeTrayItem,
  listTrayItems,
  registerTrayItem,
} from '@lucky/plugin-host/tray.js'

afterEach(() => {
  clearTrayItems()
})

describe('host tray registry', () => {
  it('orders rows by order then registration sequence and trims none of the fields', () => {
    const disposeLate = registerTrayItem({ id: 'p:late', label: 'Late', order: 200, icon: 'sparkles', group: 'custom' })
    const disposeEarly = registerTrayItem({ id: 'p:early', label: 'Early', order: 10 })
    const disposeMid = registerTrayItem({ id: 'p:mid', label: 'Mid' })
    expect(listTrayItems().map(i => i.id)).toEqual(['p:early', 'p:mid', 'p:late'])
    expect(listTrayItems()[2]).toMatchObject({ icon: 'sparkles', group: 'custom' })

    disposeEarly()
    expect(listTrayItems().map(i => i.id)).toEqual(['p:mid', 'p:late'])
    disposeMid()
    disposeLate()
    expect(listTrayItems()).toEqual([])
  })

  it('routes level-2 child clicks back to the owning plugin with the child id', async () => {
    const click = vi.fn()
    const dispose = registerTrayItem({
      id: 'p:parent',
      label: 'Parent',
      children: [
        { id: 'p:child-b', label: 'B', order: 20 },
        { id: 'p:child-a', label: 'A', order: 10, checked: true, type: 'checkbox' },
      ],
    }, click)

    expect(listTrayItems()[0]?.children?.map(c => c.id)).toEqual(['p:child-a', 'p:child-b'])
    expect(await invokeTrayItem('p:child-a')).toBe(true)
    expect(click).toHaveBeenLastCalledWith('p:child-a')
    expect(await invokeTrayItem('p:parent')).toBe(true)
    expect(click).toHaveBeenLastCalledWith('p:parent')
    expect(await invokeTrayItem('missing')).toBe(false)

    dispose()
    expect(await invokeTrayItem('p:child-a')).toBe(false)
    expect(listTrayItems()).toEqual([])
  })

  it('returns defensive copies so callers cannot mutate stored rows', () => {
    const item = { id: 'p:copy', label: 'Copy', children: [{ id: 'p:copy-child', label: 'Child' }] }
    registerTrayItem(item)
    item.children[0].label = 'Mutated'
    item.label = 'Mutated'
    const list = listTrayItems()
    expect(list[0]?.label).toBe('Copy')
    expect(list[0]?.children?.[0]?.label).toBe('Child')
    list[0]?.children?.splice(0, 1)
    expect(listTrayItems()[0]?.children?.length).toBe(1)
  })
})
