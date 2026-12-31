// personas.list seeds the built-in persona and its bundled pixel avatar on a
// fresh home, so the first panel/pet read already has the default card.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'lucky-persona-list-'))
process.env.USERPROFILE = home
process.env.HOME = home

const { handlers } = await import('@lucky/api-server/rpc/org.js')

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

void test('personas.list seeds the default persona with its avatar on a fresh home', async () => {
  const result = await handlers['personas.list']!({}) as {
    personas: Array<{ id: string; hasAvatar?: boolean; avatarVersion?: number }>
  }
  const lucky = result.personas.find(p => p.id === 'lucky')
  assert.ok(lucky)
  assert.equal(lucky.hasAvatar, true)
  assert.equal(typeof lucky.avatarVersion, 'number')
  assert.ok(existsSync(join(home, '.lucky', 'characters', 'lucky', 'avatar.png')))
})
