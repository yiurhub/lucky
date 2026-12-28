import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkDshAgentVersion, planDshAgentBump, readDshAgentVersion } from './dsh-agent-version.js'

const require = createRequire(import.meta.url)
const tsxCli = join(dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs')
const bumpScript = join(import.meta.dirname, 'bump-dsh-agent.ts')

const roots: string[] = []

interface FixtureOptions {
  readonly catalog?: Record<string, string>
  readonly cliDsh?: string
  readonly pluginPeer?: string
  readonly contractPin?: string
  readonly extraDependency?: readonly [string, string]
  readonly omitCli?: boolean
}

function write(root: string, path: string, content: unknown): void {
  const absolute = join(root, path)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`)
}

function workspace(options: FixtureOptions = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'lucky-dsh-agent-'))
  roots.push(root)
  const catalog = options.catalog ?? {
    '@deepseek-ai/dsh': '0.4.0-rc.1',
    '@deepseek-ai/dsh-tools': '0.4.0-rc.1',
    '@deepseek-ai/cordis': "'~4.3.0'",
  }
  write(root, 'pnpm-workspace.yaml', [
    'packages:',
    '  - packages/*/*',
    'catalog:',
    ...Object.entries(catalog).map(([name, value]) => `  '${name}': ${value}`),
    'minimumReleaseAgeExclude:',
    "  - '@deepseek-ai/dsh-tools@0.4.0-rc.1'",
    "  - '@deepseek-ai/cordis@4.2.0'",
    '',
  ].join('\n'))
  write(root, 'package.json', { name: 'lucky-monorepo', version: '1.0.0', private: true })
  if (options.omitCli !== true) {
    write(root, 'apps/cli/package.json', {
      name: 'lucky',
      version: '1.0.0',
      dependencies: { '@deepseek-ai/dsh': options.cliDsh ?? 'catalog:' },
    })
  }
  write(root, 'plugins/lucky-tools/package.json', {
    name: '@lucky/dsh-tools',
    version: '1.0.0',
    peerDependencies: {
      '@deepseek-ai/cordis': '~4.3.0',
      '@deepseek-ai/dsh-tools': options.pluginPeer ?? '0.4.0-rc.1',
    },
  })
  write(root, 'packages/agent/contract/package.json', {
    name: '@lucky/agent-contract',
    version: '1.0.0',
    dependencies: { '@deepseek-ai/dsh-typert-protocol': options.contractPin ?? '0.4.0-rc.1' },
  })
  write(root, 'packages/core/example/package.json', {
    name: '@lucky/example',
    version: '1.0.0',
    dependencies: {
      '@deepseek-ai/dsh-tools': 'catalog:',
      ...(options.extraDependency === undefined ? {} : { [options.extraDependency[0]]: options.extraDependency[1] }),
    },
  })
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('default dsh agent version check', () => {
  it('accepts a workspace whose catalog entries and literal pins share the default agent version', () => {
    const root = workspace()
    expect(readDshAgentVersion(root)).toBe('0.4.0-rc.1')
    expect(checkDshAgentVersion(root)).toEqual({
      ok: true,
      lines: ['dsh agent 0.4.0-rc.1: 2 catalog entries and 2 manifest pin(s) match'],
    })
  })

  it('rejects a dsh catalog entry on another version', () => {
    const root = workspace({
      catalog: {
        '@deepseek-ai/dsh': '0.4.0-rc.1',
        '@deepseek-ai/dsh-tools': '0.4.0-rc.0',
        '@deepseek-ai/cordis': "'~4.3.0'",
      },
    })
    const outcome = checkDshAgentVersion(root)
    expect(outcome.ok).toBe(false)
    expect(outcome.lines[0]).toContain('out of sync')
    expect(outcome.lines.join('\n')).toContain('catalog.@deepseek-ai/dsh-tools: 0.4.0-rc.0 (expected 0.4.0-rc.1)')
  })

  it('rejects a literal manifest pin on another version', () => {
    const root = workspace({ contractPin: '0.3.0-rc.2' })
    const outcome = checkDshAgentVersion(root)
    expect(outcome.ok).toBe(false)
    expect(outcome.lines.join('\n')).toContain(
      'packages/agent/contract/package.json: dependencies.@deepseek-ai/dsh-typert-protocol: 0.3.0-rc.2 (expected 0.4.0-rc.1)',
    )
  })

  it('rejects plugin dsh peer pins that differ from the CLI dsh line', () => {
    const root = workspace({ cliDsh: '0.4.0-rc.2' })
    const outcome = checkDshAgentVersion(root)
    expect(outcome.ok).toBe(false)
    const detail = outcome.lines.join('\n')
    expect(detail).toContain('apps/cli/package.json dependencies.@deepseek-ai/dsh: 0.4.0-rc.2 (expected 0.4.0-rc.1)')
    expect(detail).toContain('plugins/lucky-tools/package.json: peerDependencies.@deepseek-ai/dsh-tools: 0.4.0-rc.1 (expected CLI @deepseek-ai/dsh line 0.4.0-rc.2)')
  })

  it('rejects a missing CLI dsh declaration', () => {
    const root = workspace({ omitCli: true })
    const outcome = checkDshAgentVersion(root)
    expect(outcome.ok).toBe(false)
    expect(outcome.lines.join('\n')).toContain('apps/cli/package.json')
  })

  it('rejects a missing catalog declaration and a non-exact version range', () => {
    const missing = workspace({ catalog: { '@deepseek-ai/dsh-tools': '0.4.0-rc.1' } })
    expect(checkDshAgentVersion(missing)).toEqual({
      ok: false,
      lines: ['pnpm-workspace.yaml catalog must declare @deepseek-ai/dsh'],
    })
    const range = workspace({ catalog: { '@deepseek-ai/dsh': "'~0.4.0'", '@deepseek-ai/cordis': "'~4.3.0'" } })
    expect(checkDshAgentVersion(range)).toEqual({
      ok: false,
      lines: ['pnpm-workspace.yaml catalog @deepseek-ai/dsh must be an exact version, got ~0.4.0'],
    })
  })

  it('rejects a catalog: specifier with no catalog entry', () => {
    const root = workspace({ extraDependency: ['@deepseek-ai/dsh-missing', 'catalog:'] })
    const outcome = checkDshAgentVersion(root)
    expect(outcome.ok).toBe(false)
    expect(outcome.lines.join('\n')).toContain('packages/core/example/package.json: dependencies.@deepseek-ai/dsh-missing uses catalog: but the catalog has no @deepseek-ai/dsh-missing')
  })
})

describe('default dsh agent version bump planning', () => {
  it('rewrites the catalog entries, literal manifest pins, and matching release-age exclusions', () => {
    const root = workspace()
    const plan = planDshAgentBump(root, '0.4.0-rc.2')

    expect(plan.from).toBe('0.4.0-rc.1')
    expect(plan.to).toBe('0.4.0-rc.2')
    expect(plan.catalogEntries).toBe(2)
    expect(plan.manifestPins).toBe(2)
    expect(plan.minAgeEntries).toBe(1)
    expect(plan.files.map(file => file.path)).toEqual([
      'pnpm-workspace.yaml',
      'packages/agent/contract/package.json',
      'plugins/lucky-tools/package.json',
    ])
    const yaml = plan.files[0]?.content ?? ''
    expect(yaml).toContain("'@deepseek-ai/dsh': 0.4.0-rc.2")
    expect(yaml).toContain("'@deepseek-ai/dsh-tools': 0.4.0-rc.2")
    expect(yaml).toContain("'@deepseek-ai/cordis': '~4.3.0'")
    expect(yaml).toContain("'@deepseek-ai/dsh-tools@0.4.0-rc.2'")
    expect(yaml).toContain("'@deepseek-ai/cordis@4.2.0'")
    expect(plan.files[1]?.content).toContain('"@deepseek-ai/dsh-typert-protocol": "0.4.0-rc.2"')
    expect(plan.files[2]?.content).toContain('"@deepseek-ai/dsh-tools": "0.4.0-rc.2"')
    expect(plan.files[2]?.content).toContain('"@deepseek-ai/cordis": "~4.3.0"')
  })

  it('rejects an invalid target, the current version, and an out-of-sync baseline', () => {
    const root = workspace()
    expect(() => planDshAgentBump(root, 'next')).toThrow(/usage: release:dsh-agent/)
    expect(() => planDshAgentBump(root, '0.4.0-rc.1')).toThrow(/already 0\.4\.0-rc\.1/)
    const broken = workspace({ contractPin: '0.3.0-rc.2' })
    expect(() => planDshAgentBump(broken, '0.4.0-rc.2')).toThrow(/out of sync/)
  })

  it('reports a dry run without writing', () => {
    const root = workspace()
    const before = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')
    const result = spawnSync(process.execPath, [tsxCli, bumpScript, '0.4.0-rc.2', '--dry-run'], {
      cwd: root,
      encoding: 'utf8',
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('release dsh-agent: 0.4.0-rc.1 -> 0.4.0-rc.2')
    expect(result.stdout).toContain('2 catalog entries, 1 minimumReleaseAgeExclude entries')
    expect(result.stdout).toContain('2 literal pin(s) in 2 file(s)')
    expect(result.stdout).toContain('dry run, nothing written')
    expect(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')).toBe(before)
  })
})
