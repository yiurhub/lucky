// Self-check for the dsh locale adapter: the plugin provides ctx.localeSync
// over dsh's `locale` settings row, coalesces writes, and relays a dsh-side
// switch onto lucky's `locale:changed` bus.
import assert from 'node:assert/strict'
import { test } from 'vitest'

const { Context } = await import('@deepseek-ai/cordis')
const plugin = await import('@lucky/dsh-locale')
const { bus } = await import('@lucky/events')

interface LocaleFace {
  read(): Promise<string | null>
  write(locale: string): Promise<boolean>
  watch(listener: (locale: string) => void): () => void
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

void test('provides localeSync over the locale settings row and broadcasts changes', async () => {
  assert.equal(plugin.name, '@lucky/dsh-locale')
  assert.ok(plugin.inject.includes('settings'))

  let preference: string | undefined = 'zh'
  const updates: Array<{ ns: string; patch: object }> = []
  const ctx = new Context()
  const emit = ctx.emit.bind(ctx) as unknown as (event: string, ...args: unknown[]) => void
  ctx.provide('settings', {
    describe: () => [{ ns: 'locale', value: preference === undefined ? {} : { preference } }],
    update: async (ns: string, patch: { preference?: string }) => {
      updates.push({ ns, patch })
      preference = patch.preference
      emit('settings/document-updated', 'locale', 1)
    },
  } as never)

  plugin.apply(ctx)
  const service = ctx.get('localeSync') as LocaleFace | undefined
  assert.ok(service)
  assert.equal(await service.read(), 'zh')

  const events: string[] = []
  const listener = (payload: { locale?: string }): void => {
    if (typeof payload.locale === 'string') events.push(payload.locale)
  }
  bus.on('locale:changed', listener)
  try {
    // Writes resolve immediately and coalesce into one settings update.
    assert.equal(await service.write('en'), true)
    assert.equal(await service.write('en'), true)
    assert.equal(await service.read(), 'en')
    await sleep(220)
    assert.deepEqual(updates, [{ ns: 'locale', patch: { preference: 'en' } }])

    // dsh's own settings UI flipped the preference: the bus hears about it.
    preference = 'zh'
    emit('settings/document-updated', 'locale', 2)
    await sleep(10)
    assert.deepEqual(events, ['zh'])
    assert.equal(await service.read(), 'zh')
  } finally {
    bus.off('locale:changed', listener)
  }
})
