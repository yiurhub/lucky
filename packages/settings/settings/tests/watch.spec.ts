// Self-check for config.json hot reload: a directory watch reloads on an
// atomic write (temp + rename), dispatches config:changed, and ignores
// unrelated files in the lucky home (usage.db).
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, vi } from 'vitest'

const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'lucky-settings-watch-'))
process.env.USERPROFILE = home
process.env.HOME = home

const { loadConfig, onConfigChange } = await import('@lucky/settings/store.js')
const { bus, EVENTS } = await import('@lucky/events')

void test('a config.json atomic write reloads and announces; other home files do not', async () => {
  loadConfig()
  const changes: Array<{ personas?: Record<string, string> }> = []
  let busEvents = 0
  const offChange = onConfigChange((cfg) => { changes.push(cfg) })
  const onBus = (): void => { busEvents += 1 }
  bus.on(EVENTS.CONFIG_CHANGED, onBus)
  const lucky = join(home, '.lucky')
  try {
    const tmp = join(lucky, 'config.json.tmp.999')
    writeFileSync(tmp, JSON.stringify({ personas: { main: 'alice' } }))
    renameSync(tmp, join(lucky, 'config.json'))
    await vi.waitFor(() => {
      assert.ok(changes.length > 0)
      assert.ok(busEvents > 0)
      assert.equal(loadConfig().personas?.main, 'alice')
    }, { timeout: 5_000, interval: 50 })

    await new Promise((resolve) => { setTimeout(resolve, 200) })
    const before = changes.length
    writeFileSync(join(lucky, 'usage.db'), 'x')
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    assert.equal(changes.length, before)
  } finally {
    offChange()
    bus.off(EVENTS.CONFIG_CHANGED, onBus)
    rmSync(home, { recursive: true, force: true })
  }
})
