// A distilled.json written by an old/partial format must normalize to empty
// arrays instead of handing undefined to the graph's forEach call.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'lucky-distill-file-'))
const previous = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
process.env.USERPROFILE = home
process.env.HOME = home
const dir = join(home, '.lucky', 'memory', 's1')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'distilled.json'), JSON.stringify({ at: 123, model: 'm' }))

afterAll(() => {
  if (previous.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = previous.USERPROFILE
  if (previous.HOME === undefined) delete process.env.HOME
  else process.env.HOME = previous.HOME
  rmSync(home, { recursive: true, force: true })
})

const { readDistilled } = await import('@lucky/memory/distill.js')

void test('distilled input missing scenes/profile reads back as empty arrays', async () => {
  assert.deepEqual(await readDistilled('s1'), { at: 123, model: 'm', scenes: [], profile: [] })
})
