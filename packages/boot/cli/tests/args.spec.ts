// Self-check for lucky's launch-argument grammar: service tokens, permission
// flags mapped onto dsh's DSH_PERMISSION_MODE presets, and the head boundary.
import { test } from 'vitest'
import assert from 'node:assert/strict'

const { parseLaunchArgs } = await import('@lucky/boot-cli/args.js')

void test('no arguments selects the serve surface', () => {
  const launch = parseLaunchArgs([])
  assert.equal(launch.surface, 'serve')
  assert.deepEqual(launch.argv, [])
  assert.equal(launch.permissionMode, null)
  assert.equal(launch.noOpen, false)
})

void test('serve and web tokens pick lucky surfaces, --no-open is carried', () => {
  assert.equal(parseLaunchArgs(['serve']).surface, 'serve')
  const web = parseLaunchArgs(['web', '--no-open'])
  assert.equal(web.surface, 'web')
  assert.equal(web.noOpen, true)
  assert.deepEqual(web.argv, ['web', '--no-open'])
})

void test('anything else is handed to the dsh command head', () => {
  for (const argv of [['--profile', 'web'], ['headless', 'run the tests'], ['plugin', '--profile', 'web', 'list']]) {
    const launch = parseLaunchArgs(argv)
    assert.equal(launch.surface, 'head')
    assert.deepEqual(launch.argv, argv)
  }
})

void test('dangerously-skip-permissions maps to danger-full-access and is stripped', () => {
  const launch = parseLaunchArgs(['--dangerously-skip-permissions', '--profile', 'web'])
  assert.equal(launch.permissionMode, 'danger-full-access')
  assert.equal(launch.surface, 'head')
  assert.deepEqual(launch.argv, ['--profile', 'web'])
})

void test('permission modes map onto dsh presets, with a warning where dsh has none', () => {
  const cases: [string, string | null, boolean][] = [
    ['default', 'workspace-write', false],
    ['bypassPermissions', 'danger-full-access', false],
    ['acceptEdits', 'workspace-write', true],
    ['plan', 'workspace-write', true],
    ['nonsense', null, true],
  ]
  for (const [flag, mode, warns] of cases) {
    const launch = parseLaunchArgs(['--permission-mode', flag, 'serve'])
    assert.equal(launch.permissionMode, mode)
    assert.equal(launch.warning !== undefined, warns)
    assert.deepEqual(launch.argv, ['serve'])
  }
  const inline = parseLaunchArgs(['--permission-mode=bypass-permissions'])
  assert.equal(inline.permissionMode, 'danger-full-access')
  assert.deepEqual(inline.argv, [])
})

void test('dangerously-skip-permissions outranks --permission-mode', () => {
  const launch = parseLaunchArgs(['--permission-mode', 'plan', '--dangerously-skip-permissions'])
  assert.equal(launch.permissionMode, 'danger-full-access')
  assert.deepEqual(launch.argv, [])
})

void test('a missing --permission-mode value warns instead of crashing', () => {
  const launch = parseLaunchArgs(['serve', '--permission-mode'])
  assert.equal(launch.permissionMode, null)
  assert.match(launch.warning ?? '', /needs a value/u)
  assert.deepEqual(launch.argv, ['serve'])
})

void test('a permission flag before the surface token does not hide the token', () => {
  const launch = parseLaunchArgs(['--permission-mode', 'default', 'web'])
  assert.equal(launch.surface, 'web')
  assert.equal(launch.permissionMode, 'workspace-write')
  assert.deepEqual(launch.argv, ['web'])
})
