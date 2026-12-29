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
  it('orders rows by order then registration sequence and keeps icon/group', () => {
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

  it('invokes the click handler by id and returns false for unknown ids', async () => {
    const click = vi.fn()
    const dispose = registerTrayItem({ id: 'p:parent', label: 'Parent' }, click)

    expect(await invokeTrayItem('p:parent')).toBe(true)
    expect(click).toHaveBeenCalledOnce()
    expect(await invokeTrayItem('missing')).toBe(false)

    dispose()
    expect(await invokeTrayItem('p:parent')).toBe(false)
    expect(listTrayItems()).toEqual([])
  })

  it('returns defensive copies so callers cannot mutate stored rows', () => {
    const item = { id: 'p:copy', label: 'Copy' }
    registerTrayItem(item)
    item.label = 'Mutated'
    const list = listTrayItems()
    expect(list[0]?.label).toBe('Copy')
    list[0]!.label = 'Mutated'
    expect(listTrayItems()[0]?.label).toBe('Copy')
  })
})
