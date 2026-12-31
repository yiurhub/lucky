// Self-check for permissions.json hot reload: an external atomic write (temp +
// rename) is picked up by the directory watch without a polling timer.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, vi } from 'vitest'

const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'lucky-perm-watch-'))
process.env.USERPROFILE = home
process.env.HOME = home
mkdirSync(join(home, '.lucky'), { recursive: true })

const { initPermissionStore, loadPermissionMode, loadPermissions } = await import('@lucky/permissions')

void test('an external permissions.json edit reloads mode and rules', async () => {
  initPermissionStore()
  const lucky = join(home, '.lucky')
  const file = join(lucky, 'permissions.json')
  try {
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    const tmp = join(lucky, 'permissions.json.tmp.999')
    writeFileSync(tmp, JSON.stringify({
      mode: 'accept-edits',
      policy: [],
      user: [{ toolName: 'bash', ruleContent: 'git ', behavior: 'allow', createdAt: 1 }],
      project: [],
      local: [],
      session: [],
    }))
    renameSync(tmp, file)
    await vi.waitFor(() => {
      assert.equal(loadPermissionMode(), 'accept-edits')
      assert.equal(loadPermissions().user[0]?.toolName, 'bash')
    }, { timeout: 5_000, interval: 50 })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
