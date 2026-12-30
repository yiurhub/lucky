import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { describeVersions, mismatchedVersions, readVersions, releasedManifests, runVersionCheck, versionsSynchronized } from './verify-version-sync.js'

const require = createRequire(import.meta.url)
const tsxCli = join(dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs')
/** Path of the command the check spawns. */
const script = join(import.meta.dirname, 'verify-version-sync.ts')

/**
 * Build a repository holding the given manifests.
 * @param files - Manifest path to version, or to `null` for a manifest without one.
 * @returns The temporary root.
 */
function repository(files: Record<string, string | null>): string {
  const root = mkdtempSync(join(tmpdir(), 'lucky-version-sync-'))
  for (const [path, version] of Object.entries(files)) {
    const absolute = join(root, path)
    mkdirSync(dirname(absolute), { recursive: true })
    writeFileSync(absolute, JSON.stringify(version === null ? { name: 'x' } : { name: 'x', version }))
  }
  return root
}

/**
 * Build a workspace whose manifests share one version and whose default dsh
 * agent line is synchronized.
 * @param version - root and manifest version.
 * @param options - overrides for the session manifest and dsh agent version.
 * @returns The temporary root.
 */
function workspaceRepository(
  version: string,
  options: { readonly sessionVersion?: string; readonly dshAgentVersion?: string } = {},
): string {
  const root = mkdtempSync(join(tmpdir(), 'lucky-version-sync-workspace-'))
  const dshVersion = options.dshAgentVersion ?? version
  const write = (path: string, content: unknown): void => {
    const absolute = join(root, path)
    mkdirSync(dirname(absolute), { recursive: true })
    writeFileSync(absolute, typeof content === 'string' ? content : JSON.stringify(content))
  }
  write('package.json', { name: 'lucky-monorepo', version })
  write('packages/core/session/package.json', { name: '@lucky/session', version: options.sessionVersion ?? version })
  write('packages/util/assets/package.json', { name: '@lucky/assets', version })
  write('apps/web/package.json', { name: '@lucky/web', version })
  write('apps/cli/package.json', { name: 'lucky', version, dependencies: { '@deepseek-ai/dsh': 'catalog:' } })
  write('plugins/lucky-tools/package.json', {
    name: '@lucky/dsh-tools',
    version,
    peerDependencies: { '@deepseek-ai/dsh-tools': dshVersion },
  })
  write('pnpm-workspace.yaml', [
    'packages:',
    '  - packages/*/*',
    'catalog:',
    "  '@deepseek-ai/dsh': " + dshVersion,
    "  '@deepseek-ai/dsh-tools': " + dshVersion,
    '',
  ].join('\n'))
  return root
}

describe('released manifests', () => {
  it('collects the package domains, applications and plugins, and nothing deeper or beside them', () => {
    const root = repository({
      'package.json': '1.0.0',
      'packages/core/session/package.json': '1.0.0',
      'packages/util/assets/package.json': '1.0.0',
      'packages/README.md': null,
      'apps/cli/package.json': '1.0.0',
      'apps/cli/nested/package.json': '1.0.0',
      'plugins/lucky-tools/package.json': '1.0.0',
      'plugins/lucky-tools/nested/package.json': '1.0.0',
      'vendor/cordis/package.json': '4.0.5',
    })
    try {
      expect(releasedManifests(root)).toEqual([
        'apps/cli/package.json',
        'packages/core/session/package.json',
        'packages/util/assets/package.json',
        'plugins/lucky-tools/package.json',
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails instead of reporting a narrowed corpus', () => {
    const root = repository({
      'package.json': '1.0.0',
      'packages/README.md': null,
      'apps/README.md': null,
      'plugins/README.md': null,
    })
    try {
      expect(() => releasedManifests(root)).toThrow(/no released manifest/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails when a directory cannot be read', () => {
    const root = repository({
      'package.json': '1.0.0',
      'packages/core/session/package.json': '1.0.0',
      'apps/cli/package.json': '1.0.0',
      'plugins/lucky-tools/package.json': '1.0.0',
    })
    try {
      rmSync(join(root, 'plugins'), { recursive: true, force: true })
      expect(() => releasedManifests(root)).toThrow(/cannot read plugins\//)
      rmSync(join(root, 'apps'), { recursive: true, force: true })
      expect(() => releasedManifests(root)).toThrow(/cannot read apps\//)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('version synchronization', () => {
  it('accepts a tree whose released manifests all carry the root version', () => {
    const root = repository({
      'package.json': '3.0.0',
      'packages/core/session/package.json': '3.0.0',
      'packages/util/assets/package.json': '3.0.0',
      'apps/web/package.json': '3.0.0',
      'plugins/lucky-tools/package.json': '3.0.0',
    })
    try {
      const report = readVersions(root)
      expect(mismatchedVersions(report.rootVersion ?? '', report.manifests)).toEqual([])
      expect(versionsSynchronized(report)).toBe(true)
      expect(describeVersions(report)).toEqual(['4 released manifest(s) carry 3.0.0'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a manifest on another version or without one', () => {
    const root = repository({
      'package.json': '2.0.0',
      'packages/core/session/package.json': '2.0.0',
      'packages/core/agent/package.json': '1.0.0',
      'apps/cli/package.json': null,
      'plugins/lucky-tools/package.json': '2.0.0',
    })
    try {
      const report = readVersions(root)
      expect(versionsSynchronized(report)).toBe(false)
      expect(describeVersions(report)).toEqual([
        '2 of 4 released manifest(s) do not carry the root version 2.0.0:',
        '  apps/cli/package.json: no version',
        '  packages/core/agent/package.json: 1.0.0',
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects an empty corpus and a missing root version', () => {
    expect(versionsSynchronized({ rootVersion: '1.0.0', manifests: [] })).toBe(false)
    expect(versionsSynchronized({ rootVersion: undefined, manifests: [{ path: 'apps/cli/package.json', version: '1.0.0' }] })).toBe(false)
    expect(versionsSynchronized({ rootVersion: undefined, manifests: [] })).toBe(false)
  })
})

describe('verify-version-sync command', () => {
  it('exits 0 on a synchronized tree and 1 with the mismatch named', () => {
    const good = workspaceRepository('1.0.0')
    const bad = workspaceRepository('2.0.0', { sessionVersion: '1.0.0' })
    try {
      expect(runVersionCheck(good).ok).toBe(true)
      const passed = spawnSync(process.execPath, [tsxCli, script, good], { encoding: 'utf8' })
      expect(passed.status).toBe(0)
      expect(passed.stdout).toContain('5 released manifest(s) carry 1.0.0')
      expect(passed.stdout).toContain('dsh agent 1.0.0: 2 catalog entries and 1 manifest pin(s) match')
      const failed = spawnSync(process.execPath, [tsxCli, script, bad], { encoding: 'utf8' })
      expect(failed.status).toBe(1)
      expect(failed.stderr).toContain('packages/core/session/package.json: 1.0.0')
    } finally {
      rmSync(good, { recursive: true, force: true })
      rmSync(bad, { recursive: true, force: true })
    }
  })

  it('exits 1 when the default dsh agent version is out of sync', () => {
    const root = workspaceRepository('1.0.0', { dshAgentVersion: '1.0.0' })
    try {
      writeFileSync(join(root, 'plugins/lucky-tools/package.json'), JSON.stringify({
        name: '@lucky/dsh-tools',
        version: '1.0.0',
        peerDependencies: { '@deepseek-ai/dsh-tools': '1.0.1' },
      }))
      const result = spawnSync(process.execPath, [tsxCli, script, root], { encoding: 'utf8' })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('plugins/lucky-tools/package.json: peerDependencies.@deepseek-ai/dsh-tools: 1.0.1 (expected 1.0.0)')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('exits 1 when the tree cannot be read', () => {
    const root = mkdtempSync(join(tmpdir(), 'lucky-version-sync-empty-'))
    try {
      const result = spawnSync(process.execPath, [tsxCli, script, root], { encoding: 'utf8' })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('verify-version-sync:')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
