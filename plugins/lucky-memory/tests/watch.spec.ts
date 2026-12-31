// Self-check for the memory plugin's notes watch: a hand edit to USER.md
// reaches the prompt block through fs.watch without a polling timer.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, vi } from 'vitest'

// realpath expands Windows' 8.3 tmpdir spelling (ADMINI~1); libuv's recursive
// fs.watch asserts on short-name roots.
const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'lucky-memory-'))
const notes = join(home, '.lucky', 'memory')
mkdirSync(notes, { recursive: true })
writeFileSync(join(notes, 'USER.md'), '- alpha\n')
process.env.USERPROFILE = home
process.env.HOME = home

const plugin = await import('@lucky/dsh-memory')

void test('a hand edit to USER.md reaches the prompt block', async () => {
  let section: { text: (context: unknown) => string } | undefined
  let cleanup: (() => void) | undefined
  const ctx = {
    effect: (fn: () => () => void) => { cleanup = fn() },
    systemPrompt: {
      context: (opts: { text: (context: unknown) => string }) => {
        section = opts
        return () => {}
      },
    },
    tools: { register: () => () => {} },
    get: () => ({ track: () => () => {} }),
    logger: { warn: () => {} },
  }
  plugin.apply(ctx as never, {})
  assert.ok(section)
  const read = (): string => section!.text({ agent: { id: 'main' } })
  try {
    await vi.waitFor(() => { assert.match(read(), /alpha/) }, { timeout: 5_000, interval: 50 })

    writeFileSync(join(notes, 'USER.md'), '- beta\n')
    await vi.waitFor(() => { assert.match(read(), /beta/) }, { timeout: 5_000, interval: 50 })
  } finally {
    cleanup?.()
  }
})
