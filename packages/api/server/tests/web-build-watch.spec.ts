// The rebuild signal's one piece of logic: a document's change signature.
// Driven against a temp file — the served tree is never touched.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { documentSignature } from '@lucky/api-server/web-build-watch.js'

void test('a missing document is not a change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lucky-watch-'))
  try {
    assert.equal(await documentSignature(join(dir, 'index.html')), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('a rewrite moves the signature, a rewrite with the same bytes still moves it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lucky-watch-'))
  const file = join(dir, 'index.html')
  try {
    writeFileSync(file, '<div id="app"></div>')
    const first = await documentSignature(file)
    assert.notEqual(first, null)

    // Same bytes, later mtime: the watcher's whole job is to see this.
    await new Promise(r => setTimeout(r, 20))
    writeFileSync(file, '<div id="app"></div>', { flag: 'r+' })
    assert.notEqual(await documentSignature(file), first)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
