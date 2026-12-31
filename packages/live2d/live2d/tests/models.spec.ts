// The on-disk model tree: absent roots list empty without being created, and
// installed manifests resolve, serve bytes and invalidate on change.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, test } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'lucky-live2d-models-'))
process.env.USERPROFILE = home
process.env.HOME = home

const { invalidateModelList, listModels, modelResources, readModelFile, resolveModel } =
  await import('@lucky/live2d/models.js')

const live2dDir = join(home, '.lucky', 'live2d')

beforeEach(() => {
  rmSync(join(home, '.lucky'), { recursive: true, force: true })
  invalidateModelList()
})

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

function installModel(rel: string, manifest = '{}'): string {
  const dir = join(live2dDir, ...rel.split('/'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'model.model3.json'), manifest)
  invalidateModelList()
  return dir
}

void test('an absent model tree lists empty and is not created by listing', async () => {
  assert.deepEqual(await listModels(), [])
  assert.equal(await resolveModel('sese'), null)
  assert.equal(await resolveModel('../escape'), null)
  assert.equal(existsSync(live2dDir), false)
})

void test('installed models list, resolve and serve their files', async () => {
  const dir = installModel('sese')
  writeFileSync(join(dir, 'texture.png'), 'png-bytes')
  assert.deepEqual(await listModels(), [{ id: 'sese', name: 'sese' }])
  assert.equal(await resolveModel('sese'), 'model.model3.json')
  assert.equal((await readModelFile('sese', 'texture.png'))?.toString('utf-8'), 'png-bytes')
  assert.equal(await readModelFile('sese', '../outside.txt'), null)
  assert.deepEqual(await modelResources('sese'), { motions: [], expressions: [], parts: [] })
})

void test('nested model directories list by relative id and reflect removals after invalidation', async () => {
  installModel('pack/alpha')
  assert.deepEqual(await listModels(), [{ id: 'pack/alpha', name: 'pack/alpha' }])
  rmSync(join(live2dDir, 'pack'), { recursive: true, force: true })
  invalidateModelList()
  assert.deepEqual(await listModels(), [])
})
