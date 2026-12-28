// Permission store persistence: writes keep the mode and every layer, back up
// the previous file and survive as valid JSON.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'lucky-perm-store-'))
process.env.USERPROFILE = home
process.env.HOME = home
mkdirSync(join(home, '.lucky'), { recursive: true })

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

const { loadPermissionMode, loadPermissions, writePermissionMode, writePermissions } = await import('@lucky/permissions')
const file = join(home, '.lucky', 'permissions.json')
const backup = `${file}.bak`

void test('writePermissions keeps the current mode and layers', () => {
  writePermissionMode('accept-edits')
  writePermissions({
    policy: [],
    user: [{ toolName: 'bash', ruleContent: 'git ', behavior: 'allow', createdAt: 1 }],
    project: [],
    local: [{ toolName: 'write', behavior: 'deny', createdAt: 2 }],
    session: [],
  })
  assert.equal(loadPermissionMode(), 'accept-edits')
  assert.equal(loadPermissions().user[0]?.toolName, 'bash')
  assert.equal(loadPermissions().local[0]?.behavior, 'deny')
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { mode: string; user: unknown[]; local: unknown[] }
  assert.equal(saved.mode, 'accept-edits')
  assert.equal(saved.user.length, 1)
  assert.equal(saved.local.length, 1)
})

void test('a later write keeps the previous file as the backup', () => {
  assert.equal(existsSync(backup), true)
  assert.equal(JSON.parse(readFileSync(backup, 'utf8')).mode, 'accept-edits')
})
