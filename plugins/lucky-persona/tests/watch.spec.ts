// Self-check for the persona plugin's watch refresh: a persona.json edit and
// a config.json binding switch both re-render the prompt section without a
// polling timer.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, vi } from 'vitest'

// realpath expands Windows' 8.3 tmpdir spelling (ADMINI~1); libuv's recursive
// fs.watch asserts on short-name roots.
const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'lucky-persona-'))
const lucky = join(home, '.lucky')
mkdirSync(join(lucky, 'characters', 'lucky'), { recursive: true })
writeFileSync(join(lucky, 'characters', 'lucky', 'persona.json'), JSON.stringify({ id: 'lucky', name: 'ALPHA' }))
process.env.USERPROFILE = home
process.env.HOME = home

const plugin = await import('@lucky/dsh-persona')

void test('re-renders on a persona edit and on a binding switch', async () => {
  let section: { text: (context: unknown) => string } | undefined
  let cleanup: (() => void) | undefined
  const ctx = {
    effect: (fn: () => () => void) => { cleanup = fn() },
    systemPrompt: {
      section: (opts: { text: (context: unknown) => string }) => {
        section = opts
        return () => {}
      },
    },
    logger: { warn: () => {} },
  }
  plugin.apply(ctx as never, {})
  assert.ok(section)
  const read = (): string => section!.text({ agent: { id: 'main' } })
  try {
    await vi.waitFor(() => { assert.match(read(), /ALPHA/) }, { timeout: 5_000, interval: 50 })

    writeFileSync(join(lucky, 'characters', 'lucky', 'persona.json'), JSON.stringify({ id: 'lucky', name: 'BETA' }))
    await vi.waitFor(() => { assert.match(read(), /BETA/) }, { timeout: 5_000, interval: 50 })

    mkdirSync(join(lucky, 'characters', 'alice'), { recursive: true })
    writeFileSync(join(lucky, 'characters', 'alice', 'persona.json'), JSON.stringify({ id: 'alice', name: 'GAMMA' }))
    writeFileSync(join(lucky, 'config.json'), JSON.stringify({ personas: { main: 'alice' } }))
    await vi.waitFor(() => { assert.match(read(), /GAMMA/) }, { timeout: 5_000, interval: 50 })
  } finally {
    cleanup?.()
  }
})
