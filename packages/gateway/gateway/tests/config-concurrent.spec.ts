// Concurrent gateway config mutators read-modify-write the same document; the
// serialized queue must keep every field instead of letting the last write
// clobber another mutator's key.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test } from 'vitest'

const tempHome = mkdtempSync(join(tmpdir(), 'lucky-gateway-config-spec-'))
const previousEnv = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
process.env.USERPROFILE = tempHome
process.env.HOME = tempHome
const luckyDir = join(tempHome, '.lucky')
const configFile = join(luckyDir, 'gateway.json')
mkdirSync(luckyDir, { recursive: true })
writeFileSync(configFile, JSON.stringify({
  platforms: { inst: { platform: 'qqbot', enabled: false } },
  session_reset: { mode: 'none' },
}, null, 2))

afterAll(() => {
  if (previousEnv.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = previousEnv.USERPROFILE
  if (previousEnv.HOME === undefined) delete process.env.HOME
  else process.env.HOME = previousEnv.HOME
  rmSync(tempHome, { recursive: true, force: true })
})

const { createGateway } = await import('@lucky/gateway/index.js')

const host = {
  createSession: async () => 'new-session',
  turn: async (sessionId: string) => ({ sessionId, reply: '' }),
  lastActivity: async () => null,
  resolveCredential: async () => null,
  describeCredential: async () => ({ configured: false }),
  setCredential: async () => undefined,
}

void test('concurrent field writes all survive in the document', async () => {
  const engine = createGateway(host)
  const [bound, ref, mode] = await Promise.all([
    engine.setSessionBinding('inst', 'sess-1'),
    engine.credentialRef('inst', 'client_secret'),
    engine.setVoiceMode('inst', 'chat-1', 'all'),
  ])
  assert.deepEqual(bound, { ok: true })
  assert.equal(ref, 'LUCKY_GATEWAY_INST_CLIENT_SECRET')
  assert.deepEqual(mode, { ok: true })

  const saved = JSON.parse(readFileSync(configFile, 'utf8')) as {
    platforms: { inst: Record<string, unknown> }
  }
  assert.equal(saved.platforms.inst.session_id, 'sess-1')
  assert.deepEqual(saved.platforms.inst.credential_refs, { client_secret: 'LUCKY_GATEWAY_INST_CLIENT_SECRET' })
  assert.deepEqual(saved.platforms.inst.voice_modes, { 'chat-1': 'all' })
  assert.deepEqual(readdirSync(luckyDir).filter(name => name.includes('.tmp')), [])
})
