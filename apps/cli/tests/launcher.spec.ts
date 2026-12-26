// Self-check for the dsh-shaped CLI entry: the install-anchor walk lands on
// apps/cli from both the source and built entries, and `lucky desktop`
// resolves the workspace dev launcher.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appPackageJson } from '@lucky/util-core/app-paths.js'
import { desktopDevScriptPath } from '../src/desktop.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

void test('the lucky anchor is apps/cli from the source and built entries', () => {
  const original = process.argv[1] ?? ''
  try {
    for (const entry of ['apps/cli/src/bin.ts', 'apps/cli/lib/bin.js']) {
      process.argv[1] = resolve(root, entry)
      assert.equal(appPackageJson(), resolve(root, 'apps', 'cli', 'package.json'))
    }
  } finally {
    process.argv[1] = original
  }
})

void test('lucky desktop resolves the workspace dev launcher', () => {
  assert.equal(desktopDevScriptPath(root), resolve(root, 'apps', 'desktop', 'scripts', 'dev.ts'))
  assert.ok(existsSync(desktopDevScriptPath()))
})
