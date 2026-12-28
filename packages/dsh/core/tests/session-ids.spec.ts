// The session-id sweep reads dsh's authoritative store during the host boot
// hook, before the runtime reports its `ready` latch: an empty answer there is
// refused by the boot prune, so the sweep would never run.
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'

const state = vi.hoisted(() => {
  const rows: Array<{ header: { id: string } }> = []
  const archived: string[] = []
  const ctx = {
    get: (name: string) =>
      name === 'workspaceRegistry' ? { archivedSessionIds: archived } : undefined,
    sessionPersistence: { list: async () => rows },
  }
  return { hostUp: true, runtimeReady: false, rows, archived, ctx }
})

vi.mock('@lucky/agent-runtime', () => ({
  getAgentContext: async () => state.ctx,
  isAgentRuntimeReady: () => state.runtimeReady,
}))

vi.mock('@lucky/dsh-core/host.js', () => ({
  isDshHostReady: () => state.hostUp,
  getDshContext: async () => state.ctx,
}))

const { listSessionIds } = await import('@lucky/dsh-core/session-config.js')

void test('listSessionIds answers during the boot hook when the host is up but not ready yet', async () => {
  state.rows.splice(0, state.rows.length, { header: { id: 'main' } }, { header: { id: 'old' } })
  state.archived.splice(0, state.archived.length, 'old')
  state.hostUp = true
  state.runtimeReady = false
  assert.deepEqual(await listSessionIds(), ['main'])
})

void test('listSessionIds answers nothing when the host tree is down', async () => {
  state.hostUp = false
  assert.deepEqual(await listSessionIds(), [])
})
