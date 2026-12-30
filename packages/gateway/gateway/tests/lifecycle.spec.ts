// A connect that finishes after its tree was torn down (HMR reload, config
// reload, manual reconnect) must not be published: an orphan adapter socket
// would dispatch every inbound message a second time.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test } from 'vitest'

const tempHome = mkdtempSync(join(tmpdir(), 'lucky-gateway-lifecycle-'))
const previousEnv = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
process.env.USERPROFILE = tempHome
process.env.HOME = tempHome
mkdirSync(join(tempHome, '.lucky'), { recursive: true })
writeFileSync(join(tempHome, '.lucky', 'gateway.json'), JSON.stringify({
  platforms: { inst: { platform: 'fake', enabled: true } },
  session_reset: { mode: 'none' },
}, null, 2))

afterAll(async () => {
  await shutdownGateway()
  if (previousEnv.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = previousEnv.USERPROFILE
  if (previousEnv.HOME === undefined) delete process.env.HOME
  else process.env.HOME = previousEnv.HOME
  rmSync(tempHome, { recursive: true, force: true })
})

const { createGateway, initGateway, shutdownGateway, registerPlatform } = await import('@lucky/gateway/index.js')
import type { BasePlatformAdapter } from '@lucky/gateway/base-adapter.js'

const host = {
  createSession: async () => 'new-session',
  turn: async (sessionId: string) => ({ sessionId, reply: '' }),
  lastActivity: async () => null,
  resolveCredential: async () => null,
  describeCredential: async () => ({ configured: false }),
  setCredential: async () => undefined,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

function fakeAdapter(id: string, connected: Promise<boolean>, onDisconnect: () => void): BasePlatformAdapter {
  return {
    platform: 'inst',
    kind: 'fake',
    displayName: `Fake ${id}`,
    connect: () => connected,
    disconnect: async () => { onDisconnect() },
    send: async () => ({ success: true }),
  }
}

void test('a connect that resolves after shutdown is disconnected instead of published', async () => {
  const engine = createGateway(host)
  const started = deferred<undefined>()
  const gate = deferred<boolean>()
  let disconnected = 0
  registerPlatform('fake', () => {
    started.resolve(undefined)
    return fakeAdapter('stale', gate.promise, () => { disconnected += 1 })
  })
  const boot = initGateway()
  await started.promise
  await shutdownGateway()
  gate.resolve(true)
  await boot
  assert.equal(disconnected, 1)
  assert.deepEqual(engine.status().connected, [])
})

void test('a superseded reconnect is disconnected and only the latest adapter is connected', async () => {
  const engine = createGateway(host)
  const firstStarted = deferred<undefined>()
  const secondStarted = deferred<undefined>()
  const first = deferred<boolean>()
  const second = deferred<boolean>()
  let firstDisconnected = 0
  let calls = 0
  registerPlatform('fake', () => {
    calls += 1
    if (calls === 1) {
      firstStarted.resolve(undefined)
      return fakeAdapter('first', first.promise, () => { firstDisconnected += 1 })
    }
    secondStarted.resolve(undefined)
    return fakeAdapter('second', second.promise, () => undefined)
  })
  const boot = initGateway()
  await firstStarted.promise
  const reconnect = engine.reconnect('inst')
  await secondStarted.promise
  first.resolve(true)
  second.resolve(true)
  await Promise.all([boot, reconnect])
  assert.equal(firstDisconnected, 1)
  assert.deepEqual(engine.status().connected, ['inst'])
})
