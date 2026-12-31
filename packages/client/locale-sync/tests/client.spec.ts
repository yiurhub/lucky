import { expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  envelopes: [] as Array<{ endpoint: string; input: Record<string, unknown> }>,
  handlers: [] as Array<(event: string, payload: unknown) => void>,
  off: vi.fn(),
}))

vi.mock('@lucky/client-runtime/remote/index.js', () => ({
  invokeOrNull: async (endpoint: string) => {
    if (endpoint !== 'locale.get') throw new Error(`unexpected endpoint ${endpoint}`)
    return { locale: 'en' }
  },
  invokeEnvelope: async (endpoint: string, input: Record<string, unknown>) => {
    h.envelopes.push({ endpoint, input })
    return { ok: true, data: {} }
  },
}))

vi.mock('@lucky/client-runtime/apis/events.js', () => ({
  connectEvents: (onEvent: (event: string, payload: unknown) => void) => {
    h.handlers.push(onEvent)
    return h.off
  },
}))

const { apply, name } = await import('@lucky/locale-sync/client')
const { getLocaleSnapshot, setLocale } = await import('@lucky/client-runtime/i18n.js')

void it('reads the shared locale, writes picks, adopts dsh events and cleans up', async () => {
  expect(name).toBe('@lucky/locale-sync')
  setLocale('zh')
  let dispose: (() => void) | undefined
  apply({
    effect(fn: () => () => void) { dispose = fn() },
  } as never)
  try {
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(getLocaleSnapshot().locale).toBe('en')

    setLocale('zh')
    expect(h.envelopes).toEqual([{ endpoint: 'locale.set', input: { locale: 'zh' } }])
    expect(h.handlers).toHaveLength(1)

    h.handlers[0]?.('locale.changed', { locale: 'en' })
    expect(getLocaleSnapshot().locale).toBe('en')
    h.handlers[0]?.('locale.changed', { locale: 'not a tag!' })
    expect(getLocaleSnapshot().locale).toBe('en')
  } finally {
    dispose?.()
  }
  expect(h.off).toHaveBeenCalledOnce()
  setLocale('zh')
  expect(h.envelopes).toHaveLength(1)
})
