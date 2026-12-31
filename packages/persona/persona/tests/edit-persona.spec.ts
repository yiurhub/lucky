// edit_persona merges the editable fields over the on-disk card; fields the
// tool does not expose (avatar, backstory, live2d_*) must survive the write.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'lucky-edit-persona-'))
process.env.USERPROFILE = home
process.env.HOME = home

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

const { writePersona } = await import('@lucky/persona')
const { editPersonaTool } = await import('@lucky/persona/edit-persona.tool.js')

void test('edit_persona keeps avatar, backstory and live2d_config', async () => {
  await writePersona({
    id: 'lucky',
    name: 'LUCKY',
    character: 'cheerful',
    backstory: 'a long history',
    voice: 'old',
    avatar: 'avatar.png',
    live2d_model: 'custom/model',
    live2d_config: {
      expressions: { happy: ['smile'] },
      idleMotionGroups: [],
      clickActions: {},
      idleTriggerMs: 12_000,
      lipSyncParam: 'ParamMouthOpenY',
    },
  })
  const result = await editPersonaTool.invoke(
    { voice: 'new' },
    { configurable: { sessionId: 'main' } },
  )
  assert.match(String(result), /updated/u)
  const saved = JSON.parse(readFileSync(join(home, '.lucky', 'characters', 'lucky', 'persona.json'), 'utf8')) as Record<string, unknown>
  assert.equal(saved.voice, 'new')
  assert.equal(saved.avatar, 'avatar.png')
  assert.equal(saved.backstory, 'a long history')
  assert.deepEqual(saved.live2d_config, {
    expressions: { happy: ['smile'] },
    idleMotionGroups: [],
    clickActions: {},
    idleTriggerMs: 12_000,
    lipSyncParam: 'ParamMouthOpenY',
  })
})
