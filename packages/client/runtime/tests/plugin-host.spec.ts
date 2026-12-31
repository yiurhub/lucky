// @vitest-environment jsdom
// The client plugin graph boundary and its dsh-style entry reconciliation:
// unchanged revisions keep their fiber, changed revs replace one entry, new
// rows add and absent rows remove.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { parsePluginGraph, reconcileActions } from '@lucky/client-runtime/plugins/host.js'

void test('parsePluginGraph requires string id/url/rev rows', () => {
  const graph = parsePluginGraph({
    rev: 'g1',
    plugins: [{ id: 'a', url: '/client-plugins/a/client.js?rev=r1', rev: 'r1' }],
  })
  assert.equal(graph.rev, 'g1')
  assert.equal(graph.plugins.length, 1)
  assert.throws(() => parsePluginGraph({ plugins: [{ id: 'a', url: '/x' }] }), /id\/url\/rev/u)
  assert.throws(() => parsePluginGraph({}), /plugins array/u)
})

void test('reconcileActions keeps unchanged revs, adds new rows, replaces changed and removes absent', () => {
  const installed = new Map([['same', 'r1'], ['changed', 'r1'], ['gone', 'r1']])
  const rows = [
    { id: 'same', url: '/client-plugins/same/client.js?rev=r1', rev: 'r1' },
    { id: 'changed', url: '/client-plugins/changed/client.js?rev=r2', rev: 'r2' },
    { id: 'added', url: '/client-plugins/added/client.js?rev=r1', rev: 'r1' },
  ]
  const { actions, remove } = reconcileActions(installed, rows)
  assert.deepEqual(remove, ['gone'])
  assert.deepEqual(
    actions.map(entry => [entry.row.id, entry.action]),
    [['same', 'keep'], ['changed', 'replace'], ['added', 'add']],
  )
})
