import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const tsxCli = join(dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs')
const verifyScript = join(import.meta.dirname, 'verify.ts')

const roots: string[] = []

function write(root: string, path: string, content: unknown): void {
  const absolute = join(root, path)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`)
}

/**
 * A temp repository with one app, one package, one plugin and a dsh catalog.
 * @param catalogDshTools - version of the `@deepseek-ai/dsh-tools` catalog entry.
 * @returns The temporary root.
 */
function workspace(catalogDshTools = '0.4.0-rc.1'): string {
  const root = mkdtempSync(join(tmpdir(), 'lucky-release-verify-'))
  roots.push(root)
  write(root, 'pnpm-workspace.yaml', [
    'packages:',
    '  - apps/*',
    '  - packages/*/*',
    '  - plugins/*',
    'catalog:',
    "  '@deepseek-ai/dsh': 0.4.0-rc.1",
    `  '@deepseek-ai/dsh-tools': ${catalogDshTools}`,
    '',
  ].join('\n'))
  write(root, 'package.json', { name: 'lucky-monorepo', version: '1.0.0', private: true })
  write(root, 'apps/cli/package.json', {
    name: 'lucky',
    version: '1.0.0',
    dependencies: { '@deepseek-ai/dsh': 'catalog:' },
  })
  write(root, 'packages/core/example/package.json', {
    name: '@lucky/example',
    version: '1.0.0',
    dependencies: { '@lucky/dsh-tools': 'workspace:*' },
  })
  write(root, 'plugins/lucky-tools/package.json', {
    name: '@lucky/dsh-tools',
    version: '1.0.0',
    peerDependencies: { '@deepseek-ai/dsh-tools': '0.4.0-rc.1' },
  })
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('release verify command', () => {
  it('resolves the publish order and verifies the default dsh agent version', () => {
    const root = workspace()
    const result = spawnSync(process.execPath, [tsxCli, verifyScript, '--family', 'lucky'], {
      cwd: root,
      encoding: 'utf8',
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('release verify: publish order for family lucky, 3 member(s):')
    expect(result.stdout).toContain('dsh agent 0.4.0-rc.1: 2 catalog entries and 1 manifest pin(s) match')
    expect(result.stdout).toContain('release verify: family lucky, 3 member(s), 1.0.0, publish order resolved')
  })

  it('fails when a dsh agent version mirror is out of sync', () => {
    const root = workspace('0.4.0-rc.0')
    const result = spawnSync(process.execPath, [tsxCli, verifyScript, '--family', 'lucky'], {
      cwd: root,
      encoding: 'utf8',
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('catalog.@deepseek-ai/dsh-tools: 0.4.0-rc.0 (expected 0.4.0-rc.1)')
  })
})
