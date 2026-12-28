// A failed archive must refuse the delete before any lucky-side teardown
// (config bindings, notes) runs: the session is still listed by dsh.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test, vi } from 'vitest'

const tempHome = mkdtempSync(join(tmpdir(), 'lucky-delete-session-'))
process.env.USERPROFILE = tempHome
process.env.HOME = tempHome
const luckyDir = join(tempHome, '.lucky')
mkdirSync(luckyDir, { recursive: true })
const configFile = join(luckyDir, 'config.json')
writeFileSync(configFile, JSON.stringify({
  api: { port: 14521 },
  agent: { runtime: 'dsh' },
  defaults: { tts: { primary: 'edge' }, cwd: '' },
  personas: { 'sid-1': 'lucky' },
}, null, 2))

const state = vi.hoisted(() => ({
  runtimeReady: true,
  archiveError: true,
}))

vi.mock('@lucky/agent-runtime', () => ({
  getAgentContext: async () => ({
    workspaceRegistry: {
      archivedSessionIds: [] as string[],
      archiveSession: async () => {
        if (state.archiveError) throw new Error('archive failed')
      },
    },
  }),
  isAgentRuntimeReady: () => state.runtimeReady,
}))

vi.mock('@lucky/dsh-core/host.js', () => ({
  isDshHostReady: () => true,
  getDshContext: async () => { throw new Error('unused') },
}))

afterAll(() => {
  rmSync(tempHome, { recursive: true, force: true })
})

const { deleteSession } = await import('@lucky/dsh-core/session-config.js')

void test('deleteSession refuses when the dsh archive is unavailable', async () => {
  state.runtimeReady = false
  assert.equal(await deleteSession('sid-1', 'api:sessions'), false)
  const cfg = JSON.parse(readFileSync(configFile, 'utf8')) as { personas: Record<string, string> }
  assert.equal(cfg.personas['sid-1'], 'lucky')
})

void test('deleteSession refuses when archiving throws', async () => {
  state.runtimeReady = true
  state.archiveError = true
  assert.equal(await deleteSession('sid-1', 'api:sessions'), false)
  const cfg = JSON.parse(readFileSync(configFile, 'utf8')) as { personas: Record<string, string> }
  assert.equal(cfg.personas['sid-1'], 'lucky')
})
