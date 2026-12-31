// The artifact revision the client-hmr watch publishes: dsh's metadata hash
// (mtime/ctime/size), driven against a temp file — the served tree is never touched.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { artifactSignature } from '@lucky/api-server/web-build-watch.js'

void test('a missing artifact has no revision', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lucky-watch-'))
  try {
    assert.equal(artifactSignature(join(dir, 'index.html')), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('a rewrite moves the revision, a rewrite with the same bytes still moves it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lucky-watch-'))
  const file = join(dir, 'index.html')
  try {
    writeFileSync(file, '<div id="app"></div>')
    const first = artifactSignature(file)
    assert.notEqual(first, null)
    assert.match(first ?? '', /^[0-9a-f]{12}$/u)

    // Same bytes, later metadata: the watcher's whole job is to see this.
    await new Promise(r => setTimeout(r, 20))
    writeFileSync(file, '<div id="app"></div>', { flag: 'r+' })
    assert.notEqual(artifactSignature(file), first)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
