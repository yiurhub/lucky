import assert from 'node:assert/strict'
import test from 'node:test'
import { InvalidInstallSpecError, parseInstallSpec } from './install-spec.js'

void test('a registry name carries its optional range', () => {
  assert.deepEqual(parseInstallSpec('lucky-plugin'), { kind: 'registry', spec: 'lucky-plugin', name: 'lucky-plugin' })
  assert.deepEqual(parseInstallSpec('@scope/pkg@^1.2.0'), {
    kind: 'registry', spec: '@scope/pkg@^1.2.0', name: '@scope/pkg', range: '^1.2.0',
  })
})

void test('an absolute directory is a path, a tarball is a tarball', () => {
  assert.equal(parseInstallSpec('C:/plugins/local').kind, 'path')
  assert.equal(parseInstallSpec('C:/plugins/local/pkg.tgz').kind, 'tarball')
  assert.equal(parseInstallSpec('https://example.com/pkg.tar.gz').kind, 'tarball')
})

void test('git shorthands and hosted repository URLs are git specs', () => {
  assert.equal(parseInstallSpec('github:owner/repo').kind, 'git')
  assert.equal(parseInstallSpec('https://github.com/owner/repo.git').kind, 'git')
  assert.equal(parseInstallSpec('git+ssh://git@example.com/owner/repo').kind, 'git')
})

void test('a relative path and a bare URL are refused', () => {
  assert.throws(() => parseInstallSpec('./local'), InvalidInstallSpecError)
  assert.throws(() => parseInstallSpec('https://example.com/readme'), InvalidInstallSpecError)
  assert.throws(() => parseInstallSpec(''), InvalidInstallSpecError)
})
