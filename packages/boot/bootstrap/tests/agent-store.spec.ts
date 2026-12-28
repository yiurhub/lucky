// Agent defs are one JSON file per agent under ~/.lucky/agents; a name that
// escapes that directory must be refused before any write or unlink.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test } from 'vitest'

const tempHome = mkdtempSync(join(tmpdir(), 'lucky-agent-store-spec-'))
const previousEnv = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
process.env.USERPROFILE = tempHome
process.env.HOME = tempHome
const luckyDir = join(tempHome, '.lucky')
const agentsDir = join(luckyDir, 'agents')

afterAll(() => {
  if (previousEnv.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = previousEnv.USERPROFILE
  if (previousEnv.HOME === undefined) delete process.env.HOME
  else process.env.HOME = previousEnv.HOME
  rmSync(tempHome, { recursive: true, force: true })
})

const store = await import('@lucky/bootstrap/agent-store.js')

void test('invalid agent names are not path segments', () => {
  for (const bad of ['', '.', '..', '../config', 'a/b', 'a\\b', 'trailing.', ' name', 'a:b', 'a?b']) {
    assert.equal(store.isSafeAgentName(bad), false, bad)
  }
  for (const good of ['main', 'worker-1', '角色', 'my agent']) {
    assert.equal(store.isSafeAgentName(good), true, good)
  }
})

void test('writeAgent and deleteAgentFile refuse names escaping the agents directory', async () => {
  mkdirSync(luckyDir, { recursive: true })
  const config = join(luckyDir, 'config.json')
  writeFileSync(config, '{"sentinel":true}')

  await assert.rejects(
    store.writeAgent({ name: '../config', sessionId: 's', description: '' }),
    /invalid agent name/u,
  )
  assert.equal(readFileSync(config, 'utf8'), '{"sentinel":true}')

  await assert.rejects(store.deleteAgentFile('../config'), /invalid agent name/u)
  assert.equal(existsSync(config), true)
})

void test('a normal agent def round-trips under agents/<name>.json', async () => {
  await store.writeAgent({ name: 'worker', sessionId: 'sid-1', description: 'work' })
  const file = join(agentsDir, 'worker.json')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    name: 'worker',
    sessionId: 'sid-1',
    description: 'work',
  })
  await store.deleteAgentFile('worker')
  assert.equal(existsSync(file), false)
})
