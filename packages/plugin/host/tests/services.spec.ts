import { afterEach, test } from 'vitest'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { bus } from '@lucky/events'
import * as host from '@lucky/plugin-host'
import { clearTrayItems, listTrayItems } from '@lucky/plugin-host/tray.js'

afterEach(() => {
  clearTrayItems()
})

interface TestEvents {
  on(name: string, listener: (payload: unknown) => void): () => void
}

test('provides lucky services directly on the host context, not under a namespace', async () => {
  const root = new Context()
  await root.plugin({ name: host.name, apply: host.apply })
  assert.equal(root.get('lucky'), undefined)
  const tray = root.get('tray') as { register: (item: { id: string; label: string; order?: number }) => () => void }
  const personas = root.get('personas') as { list: () => Promise<unknown[]>; get: (id: string) => Promise<unknown> }
  const adapters = root.get('adapters') as { register: () => () => void; registerSource: () => () => void }
  const config = root.get('luckyConfig') as { get: () => { api: { port: number } } }
  assert.equal(typeof tray.register, 'function')
  assert.equal(typeof personas.list, 'function')
  assert.equal(typeof personas.get, 'function')
  assert.equal(typeof adapters.register, 'function')
  assert.equal(typeof adapters.registerSource, 'function')
  assert.equal(typeof config.get().api.port, 'number')

  const disposer = tray.register({ id: 'test:row', label: 'Test row' })
  assert.deepEqual(listTrayItems().map(row => row.id), ['test:row'])
  disposer()
  assert.deepEqual(listTrayItems(), [])
})

test('forwards lucky bus events onto the Cordis context for ctx.on subscribers', async () => {
  const root = new Context()
  await root.plugin({ name: host.name, apply: host.apply })
  const seen: unknown[] = []
  const events = root as unknown as TestEvents
  const off = events.on('plugins:changed', payload => seen.push(payload))
  bus.emit('plugins:changed', { ok: true })
  off()
  assert.deepEqual(seen, [{ ok: true }])
})
