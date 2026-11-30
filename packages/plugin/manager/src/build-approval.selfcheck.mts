import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  approveBuilds,
  BuildApprovalError,
  blockedBuildNames,
  listPendingBuilds,
  recordPendingBuilds,
} from './build-approval.js'

void test('the blocked names pnpm reports are exact keys', () => {
  assert.deepEqual(
    blockedBuildNames('Ignored build scripts: esbuild@0.25.0, sharp@0.34.0'),
    ['esbuild@0.25.0', 'sharp@0.34.0'],
  )
  assert.deepEqual(blockedBuildNames('nothing blocked'), [])
})

void test('a recorded build waits for approval, then leaves the pending list', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lucky-builds-'))
  try {
    await writeFile(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    assert.deepEqual(await recordPendingBuilds(dir, 'Ignored build scripts: esbuild@0.25.0'), ['esbuild@0.25.0'])
    assert.deepEqual(await listPendingBuilds(dir), ['esbuild@0.25.0'])
    await approveBuilds(dir, ['esbuild@0.25.0'])
    assert.deepEqual(await listPendingBuilds(dir), [])
    await assert.rejects(() => approveBuilds(dir, ['missing']), BuildApprovalError)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
