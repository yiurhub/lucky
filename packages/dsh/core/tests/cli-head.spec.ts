// Self-check for the launcher profile scan that seeds dsh's runCli with
// lucky's install anchor: only the launcher flag region is read, and inner
// app arguments never become the profile.
import { test } from 'vitest'
import assert from 'node:assert/strict'

const { launcherProfile } = await import('@lucky/dsh-core/cli-head.js')

void test('a bare first token names the profile, as dsh expands it to --profile', () => {
  assert.deepEqual(launcherProfile(['headless', 'run the tests']), { name: 'headless' })
  assert.deepEqual(launcherProfile(['--profile', 'web', '--patch', 'a.yml', '-h']), { name: 'web' })
  assert.deepEqual(launcherProfile(['--profile=web']), { name: 'web' })
  assert.deepEqual(launcherProfile(['--patch', 'a.yml', '--profile', 'web']), { name: 'web' })
})

void test('plugin is dsh subcommand, not a profile, and its --profile is not loaded', () => {
  assert.deepEqual(launcherProfile(['plugin', '--profile', 'web', 'add', 'x']), {})
})

void test('from-default-profile is carried with the profile it resets', () => {
  assert.deepEqual(launcherProfile(['rescue', '--from-default-profile', 'web']), { name: 'rescue', fromDefault: 'web' })
  assert.deepEqual(launcherProfile(['--profile', 'rescue', '--from-default-profile=web']), { name: 'rescue', fromDefault: 'web' })
})

void test('help, version and missing values name no profile', () => {
  assert.deepEqual(launcherProfile([]), {})
  assert.deepEqual(launcherProfile(['-h']), {})
  assert.deepEqual(launcherProfile(['--profile']), {})
  assert.deepEqual(launcherProfile(['--dump-config', '--profile', 'web']), { name: 'web' })
})

void test('inner app arguments after the launcher flags never name a profile or reset', () => {
  assert.deepEqual(launcherProfile(['--profile', 'web', '--', '--from-default-profile', 'foo']), { name: 'web' })
  assert.deepEqual(launcherProfile(['--profile', 'web', '--resume', '--from-default-profile', 'foo']), { name: 'web' })
})
