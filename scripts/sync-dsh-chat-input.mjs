#!/usr/bin/env node
/**
 * Keep the pet composer aligned with dsh's own chat input.
 *
 * The menu implementation and its sheet are copied from dsh (the source files
 * live beside the pet composer); the card geometry is the dsh InputBar card
 * scaled down. This records the dsh revision those were taken from and fails
 * when the upstream files change, so a dsh bump cannot silently leave the two
 * composers on different styling contracts.
 *
 * Usage:
 *   node scripts/sync-dsh-chat-input.mjs          # check for drift
 *   node scripts/sync-dsh-chat-input.mjs --write  # record the current dsh
 */
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dsh = resolve(process.env.DSH_SOURCE ?? join(repo, '..', 'deepseek-harness'))
const manifest = join(repo, 'packages/client/chat/src/dsh-input.sync.json')
const sources = {
  menu: 'packages/client/ui-input-trigger/src/client/MenuView.tsx',
  menuCss: 'packages/client/ui-input-trigger/src/client/MenuView.module.css',
  inputCss: 'packages/client/ui-conversation/src/client/skeleton/InputBar.module.css',
}
const expected = {
  menu: 'packages/client/chat/src/menu-view.tsx',
  menuCss: 'packages/client/chat/src/menu-view.module.css',
  inputCss: 'packages/client/chat/src/input.module.css',
}
const hash = text => createHash('sha256').update(text).digest('hex')
const write = process.argv.includes('--write')

const upstream = {}
for (const [key, path] of Object.entries(sources)) {
  upstream[key] = hash(await readFile(join(dsh, path), 'utf8'))
}

const current = JSON.parse(await readFile(manifest, 'utf8').catch(() => '{}'))
const drift = Object.entries(upstream).filter(([key, value]) => current[key] !== value)

// The composer must keep using dsh's field tokens rather than growing its own
// material. This is the one part of the contract a hash cannot express.
const composer = await readFile(join(repo, expected.inputCss), 'utf8')
const missing = [
  '--dsw-specific-input-major',
  '--dsw-alias-border-l2',
  '--dsw-radius-panel',
].filter(token => !composer.includes(`var(${token})`))

if (write) {
  await writeFile(manifest, JSON.stringify(upstream, null, 2) + '\n')
  console.log(`dsh chat input: recorded ${Object.keys(sources).length} source hashes`)
} else if (drift.length > 0 || missing.length > 0) {
  for (const [key] of drift) console.error(`drift: ${sources[key]}`)
  for (const token of missing) console.error(`composer is missing ${token}`)
  process.exitCode = 1
} else {
  console.log('dsh chat input: aligned')
}
