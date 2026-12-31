// Default persona seeding: the fresh card carries the bundled pixel avatar and
// no Live2D model binding, while existing installs keep user edits and only
// gain the default avatar when none exists and lose a stale bundled-model id.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, test } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'lucky-default-persona-'))
process.env.USERPROFILE = home
process.env.HOME = home

const { ensureDefaultPersona, getPersona, invalidatePersonaCache } = await import('@lucky/persona')
const { invalidateModelList } = await import('@lucky/live2d/models.js')

const luckyDir = join(home, '.lucky', 'characters', 'lucky')
const personaPath = join(luckyDir, 'persona.json')
const avatarPath = join(luckyDir, 'avatar.png')

beforeEach(() => {
  rmSync(luckyDir, { recursive: true, force: true })
  rmSync(join(home, '.lucky', 'live2d'), { recursive: true, force: true })
  invalidatePersonaCache()
  invalidateModelList()
})

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

function writePersonaFile(value: Record<string, unknown>): void {
  mkdirSync(luckyDir, { recursive: true })
  writeFileSync(personaPath, JSON.stringify(value), 'utf-8')
}

void test('existing install gains the avatar and drops an uninstalled bundled-model binding', async () => {
  writePersonaFile({ id: 'lucky', name: 'Mine', live2d_model: 'lucky/model' })
  await ensureDefaultPersona()
  assert.ok(existsSync(avatarPath))
  const saved = JSON.parse(readFileSync(personaPath, 'utf-8')) as Record<string, unknown>
  assert.equal(saved.name, 'Mine')
  assert.equal(saved.avatar, 'avatar.png')
  assert.equal('live2d_model' in saved, false)
})

void test('existing install keeps the bundled-model binding when that model is installed', async () => {
  const modelDir = join(home, '.lucky', 'live2d', 'lucky', 'model')
  mkdirSync(modelDir, { recursive: true })
  writeFileSync(join(modelDir, 'lucky.model3.json'), '{}')
  writePersonaFile({ id: 'lucky', name: 'Mine', live2d_model: 'lucky/model' })
  await ensureDefaultPersona()
  assert.ok(existsSync(avatarPath))
  const saved = JSON.parse(readFileSync(personaPath, 'utf-8')) as Record<string, unknown>
  assert.equal(saved.live2d_model, 'lucky/model')
  assert.equal(saved.avatar, 'avatar.png')
})

void test('existing user edits and avatar bytes are never overwritten', async () => {
  mkdirSync(luckyDir, { recursive: true })
  writeFileSync(avatarPath, Buffer.from('custom-avatar'))
  writePersonaFile({ id: 'lucky', name: 'Custom', avatar: 'avatar.png', live2d_model: 'custom/model' })
  await ensureDefaultPersona()
  assert.equal(readFileSync(avatarPath, 'utf-8'), 'custom-avatar')
  const saved = JSON.parse(readFileSync(personaPath, 'utf-8')) as Record<string, unknown>
  assert.equal(saved.name, 'Custom')
  assert.equal(saved.live2d_model, 'custom/model')
})

// Last: resolving through getPersona starts the persona watcher on the temp
// characters directory, which must not be removed mid-run on Windows.
void test('fresh seed writes the default persona with its pixel avatar and no model binding', async () => {
  const persona = await getPersona('lucky')
  assert.ok(persona)
  assert.equal(persona.avatar, 'avatar.png')
  assert.equal('live2d_model' in persona, false)
  assert.ok(existsSync(avatarPath))
  const png = readFileSync(avatarPath)
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal(png.readUInt32BE(16), 256)
  assert.equal(png.readUInt32BE(20), 256)
  assert.ok(png.length < 64 * 1024)
})
