// Self-check for the knowledge plugin's file-watch refresh: a knowledge-doc
// edit and a persona binding switch both re-render the prompt block without a
// polling timer.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, vi } from 'vitest'

// realpath expands Windows' 8.3 tmpdir spelling (ADMINI~1); libuv's recursive
// fs.watch asserts on short-name roots.
const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'lucky-knowledge-'))
const lucky = join(home, '.lucky')
const catalog = (filePath: string) => JSON.stringify([
  { id: 'facts', name: 'facts', uri: `knowledge://${filePath}`, docType: 'json', filePath, importedAt: 1 },
])
mkdirSync(join(lucky, 'knowledge', 'lucky'), { recursive: true })
writeFileSync(join(lucky, 'knowledge', 'lucky', 'facts.json'), '{"facts":["alpha"]}')
writeFileSync(join(lucky, 'knowledge', 'lucky', 'catalog.json'), catalog('lucky/facts.json'))
process.env.USERPROFILE = home
process.env.HOME = home

const plugin = await import('@lucky/dsh-knowledge')

void test('re-renders on a knowledge-doc edit and on a persona binding switch', async () => {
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
    logger: { warn: () => {} },
  }
  plugin.apply(ctx as never, {})
  assert.ok(section)
  const read = (): string => section!.text({ agent: { id: 'main' } })
  try {
    await vi.waitFor(() => { assert.match(read(), /alpha/) }, { timeout: 5_000, interval: 50 })

    writeFileSync(join(lucky, 'knowledge', 'lucky', 'facts.json'), '{"facts":["beta"]}')
    await vi.waitFor(() => { assert.match(read(), /beta/) }, { timeout: 5_000, interval: 50 })

    mkdirSync(join(lucky, 'characters', 'alice'), { recursive: true })
    writeFileSync(join(lucky, 'characters', 'alice', 'persona.json'), JSON.stringify({ id: 'alice', name: 'Alice' }))
    mkdirSync(join(lucky, 'knowledge', 'alice'), { recursive: true })
    writeFileSync(join(lucky, 'knowledge', 'alice', 'facts.json'), '{"facts":["gamma"]}')
    writeFileSync(join(lucky, 'knowledge', 'alice', 'catalog.json'), catalog('alice/facts.json'))
    writeFileSync(join(lucky, 'config.json'), JSON.stringify({ personas: { main: 'alice' } }))
    await vi.waitFor(() => { assert.match(read(), /gamma/) }, { timeout: 5_000, interval: 50 })
  } finally {
    cleanup?.()
  }
})
