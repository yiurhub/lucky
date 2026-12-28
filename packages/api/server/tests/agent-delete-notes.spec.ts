// Agent deletion only drops a session's notes once the session itself was
// removed; a failed (or refused) removal must leave the conversation's notes
// intact. An invalid agent name is refused before any side effect.
import assert from 'node:assert/strict'
import { beforeEach, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
  remove: 'reject' as 'reject' | 'false' | 'true',
  removed: [] as string[],
  forgotten: [] as string[],
}))

vi.mock('@lucky/memory', () => ({
  forgetSessionNotes: async (sid: string) => { state.forgotten.push(sid) },
}))

vi.mock('@lucky/api-server/session-console.js', () => ({
  sessionConsole: async () => ({
    remove: async (sid: string) => {
      state.removed.push(sid)
      if (state.remove === 'reject') throw new Error('remove failed')
      return state.remove === 'true'
    },
    reset: async () => true,
  }),
}))

vi.mock('@lucky/bootstrap/agent-store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/bootstrap/agent-store.js')>()
  return {
    ...actual,
    writeAgent: async () => undefined,
    deleteAgentFile: async () => undefined,
    listAgentDefs: async () => [],
  }
})

const { handlers } = await import('@lucky/api-server/rpc/session.js')
const registry = await import('@lucky/agent/registry.js')

const registerWorker = (): void => {
  registry.registerAgent({ name: 'worker', sessionId: 'sid-1', description: '', status: 'idle' })
}

beforeEach(() => {
  registry.unregisterAgent('worker')
  state.removed.length = 0
  state.forgotten.length = 0
})

void test('agent delete keeps session notes when the session removal rejects', async () => {
  registerWorker()
  state.remove = 'reject'
  const result = await handlers['agents.delete']({ name: 'worker' })
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(state.removed, ['sid-1'])
  assert.deepEqual(state.forgotten, [])
})

void test('agent delete keeps session notes when the session removal reports false', async () => {
  registerWorker()
  state.remove = 'false'
  await handlers['agents.delete']({ name: 'worker' })
  assert.deepEqual(state.forgotten, [])
})

void test('agent delete drops session notes after the session removal succeeds', async () => {
  registerWorker()
  state.remove = 'true'
  await handlers['agents.delete']({ name: 'worker' })
  assert.deepEqual(state.forgotten, ['sid-1'])
})

void test('agent create refuses a path-like name before creating a session', async () => {
  await assert.rejects(async () => {
    await handlers['agents.create']({ name: '../config' })
  }, /invalid agent name/u)
})
