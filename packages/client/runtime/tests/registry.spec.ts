import { test } from 'vitest'
import assert from 'node:assert/strict'
import { ExtensionRegistry } from '@lucky/client-runtime/plugins/registry.js'

void test('registry: order, shadowing and disposal', () => {
  const registry = new ExtensionRegistry<{ name: string }>()
  const offA = registry.register('a', { name: 'a' }, { order: 20 })
  const offB = registry.register('b', { name: 'b' }, { order: 10 })
  assert.deepEqual(registry.entries().map(e => e.id), ['b', 'a'])

  const offOverride = registry.override('a', { name: 'a2' })
  assert.equal(registry.get('a')?.name, 'a2')
  offOverride()
  assert.equal(registry.get('a')?.name, 'a')

  offB()
  assert.deepEqual(registry.entries().map(e => e.id), ['a'])
  offA()
  assert.deepEqual(registry.entries(), [])
})
