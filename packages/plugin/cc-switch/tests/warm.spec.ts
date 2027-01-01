// cc-switch warm-up: the disk-cache load and the plugin's background
// extraction must populate memory once, refresh on exe mtime changes and stay
// contained when the exe is absent.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, test } from 'vitest'
import { ccSwitchPresets, ccSwitchUsageConfig, warmCcSwitch } from '@lucky/cc-switch/cc-switch.js'
import * as plugin from '@lucky/cc-switch'

const tempDir = mkdtempSync(join(tmpdir(), 'lucky-cc-switch-warm-'))
mkdirSync(join(tempDir, 'exe'), { recursive: true })
const cacheFiles: string[] = []
const previousExe = process.env.CC_SWITCH_EXE

afterAll(() => {
  if (previousExe === undefined) delete process.env.CC_SWITCH_EXE
  else process.env.CC_SWITCH_EXE = previousExe
  for (const file of cacheFiles) {
    try {
      rmSync(file, { force: true })
    } catch {
      /* disposable */
    }
  }
  try {
    rmSync(tempDir, { recursive: true, force: true })
  } catch {
    /* disposable */
  }
})

const fixture = (name: string, seconds: number, note: string): { exe: string; note: string } => {
  const exe = join(tempDir, 'exe', `${name}.exe`)
  writeFileSync(exe, 'fixture')
  utimesSync(exe, seconds, seconds)
  const key = String(statSync(exe).mtimeMs).replace(/D/gu, '')
  const id = createHash('sha1').update(exe).digest('hex').slice(0, 12)
  const cacheFile = join(tmpdir(), `lucky-cc-switch-${id}-${key}.json`)
  writeFileSync(cacheFile, JSON.stringify({
    version: 5,
    presets: [{ id: `preset-${note}`, name: `Preset ${note}`, baseUrl: 'https://example.com', api: 'openai_chat', models: ['m1'] }],
    iconList: [],
    icons: [],
    usage: { templates: [], defaults: {}, codingPlans: [], balances: [], strings: { bench: note }, tierLabels: {} },
    form: { apiFormats: [], categories: [], authFields: [] },
  }))
  cacheFiles.push(cacheFile)
  return { exe, note }
}

const fakeHostCtx = (): { ctx: unknown; dispose: () => void } => {
  const disposers: Array<() => void> = []
  const off = (): void => {}
  const ctx = {
    effect: (fn: () => (() => void) | undefined) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    adapters: { register: off, registerSource: off },
  }
  return {
    ctx,
    dispose: () => {
      for (const fn of disposers.splice(0)) fn()
    },
  }
}

void test('warmCcSwitch fills the in-memory extract and refreshes on mtime change', () => {
  const first = fixture('first', 1_700_000_100, 'warm-one')
  process.env.CC_SWITCH_EXE = first.exe
  warmCcSwitch()
  assert.equal(ccSwitchUsageConfig()?.strings.bench, 'warm-one')
  assert.equal(ccSwitchPresets()?.[0]?.id, 'preset-warm-one')

  // Same exe path, new mtime: the next call must pick up the new cache.
  const second = fixture('first', 1_700_000_200, 'warm-two')
  assert.equal(second.note, 'warm-two')
  assert.equal(ccSwitchUsageConfig()?.strings.bench, 'warm-two')
})

void test('plugin apply schedules the warm off the apply path and contains missing exes', async () => {
  const { ctx, dispose } = fakeHostCtx()
  const fixtureA = fixture('plugin', 1_700_000_300, 'plugin-warm')
  process.env.CC_SWITCH_EXE = fixtureA.exe
  plugin.apply(ctx as never)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(ccSwitchUsageConfig()?.strings.bench, 'plugin-warm')
  dispose()

  const missingCtx = fakeHostCtx()
  process.env.CC_SWITCH_EXE = join(tempDir, 'exe', 'missing.exe')
  assert.doesNotThrow(() => { plugin.apply(missingCtx.ctx as never) })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(ccSwitchPresets(), null)
  missingCtx.dispose()
})
