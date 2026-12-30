import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const tsxCli = join(dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs')
const bumpScript = join(import.meta.dirname, 'bump.ts')

const roots: string[] = []

function write(path: string, manifest: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(manifest)}\n`)
}

/**
 * A temp repository shaped like lucky's workspace, outside the real checkout.
 * @returns The temporary root.
 */
function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'lucky-release-bump-'))
  roots.push(root)
  write(join(root, 'package.json'), { name: 'lucky-monorepo', version: '1.0.0', private: true })
  write(join(root, 'packages/core/example/package.json'), { name: '@lucky/example', version: '1.0.0' })
  write(join(root, 'packages/util/assets/package.json'), { name: '@lucky/assets', version: '1.0.0' })
  write(join(root, 'apps/cli/package.json'), { name: 'lucky', version: '1.0.0' })
  write(join(root, 'apps/desktop/package.json'), { name: 'lucky-live2d', version: '1.0.0', private: true })
  write(join(root, 'plugins/lucky-tools/package.json'), { name: '@lucky/dsh-tools', version: '1.0.0' })
  return root
}

function runBump(root: string, args: readonly string[]) {
  return spawnSync(process.execPath, [tsxCli, bumpScript, ...args], { cwd: root, encoding: 'utf8' })
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('release bump command', () => {
  it('plans a shared bump across root, packages, apps and plugins in a dry run without writing', () => {
    const root = workspace()
    const result = runBump(root, ['--family', 'lucky', 'minor', '--dry-run'])

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('release bump: family lucky -> 1.1.0')
    expect(result.stdout).toContain('package.json: 1.0.0 -> 1.1.0')
    expect(result.stdout).toContain('packages/util/assets: 1.0.0 -> 1.1.0')
    expect(result.stdout).toContain('apps/desktop: 1.0.0 -> 1.1.0')
    expect(result.stdout).toContain('plugins/lucky-tools: 1.0.0 -> 1.1.0')
    expect(result.stdout).toContain('release bump: dry run, nothing written')

    const onDisk = JSON.parse(readFileSync(join(root, 'packages/core/example/package.json'), 'utf8')) as { version: string }
    expect(onDisk.version).toBe('1.0.0')
  })

  it('accepts an explicit prerelease version', () => {
    const root = workspace()
    const result = runBump(root, ['--family', 'lucky', '2.0.0-rc.1', '--dry-run'])

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('release bump: family lucky -> 2.0.0-rc.1')
  })

  it('refuses a malformed version request', () => {
    const root = workspace()
    const result = runBump(root, ['--family', 'lucky', 'next', '--dry-run'])

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('usage: release:lucky <major|minor|patch|x.y.z>')
  })
})
