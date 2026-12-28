/** Release family discovery, publish order, tag naming, and version planning. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { releaseFamily, type ReleaseMember } from './families.js'
import { planShared } from './bump.js'

/**
 * A release member standing in for a manifest on disk.
 * @param directory - repository-relative package directory.
 * @param name - package name.
 * @param manifest - manifest fields the subject reads.
 * @returns The member.
 */
function member(directory: string, name: string, manifest: Record<string, unknown> = {}): ReleaseMember {
  return { directory, name, version: '0.0.1', manifest }
}

const roots: string[] = []

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'lucky-release-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('release families', () => {
  it('discovers package groups, flat packages, applications and plugins, excluding private manifests', () => {
    const root = temporaryRoot()
    write(join(root, 'packages/core/library/package.json'), '{"name":"@lucky/library","version":"0.0.1"}\n')
    write(join(root, 'packages/assets/package.json'), '{"name":"@lucky/assets","version":"0.0.1"}\n')
    write(join(root, 'apps/cli/package.json'), '{"name":"lucky","version":"0.0.1"}\n')
    write(join(root, 'apps/desktop/package.json'), '{"name":"lucky-live2d","version":"0.0.1","private":true}\n')
    write(join(root, 'plugins/lucky-tools/package.json'), '{"name":"@lucky/dsh-tools","version":"0.0.1"}\n')

    expect(releaseFamily('lucky').members(root).map(entry => ({ directory: entry.directory, name: entry.name }))).toEqual([
      { directory: 'apps/cli', name: 'lucky' },
      { directory: 'packages/assets', name: '@lucky/assets' },
      { directory: 'packages/core/library', name: '@lucky/library' },
      { directory: 'plugins/lucky-tools', name: '@lucky/dsh-tools' },
    ])
  })

  it('excludes private applications from the publish set', () => {
    const root = temporaryRoot()
    write(join(root, 'apps/public/package.json'), '{"name":"@lucky/public","version":"0.0.1"}\n')
    write(join(root, 'apps/private/package.json'), '{"name":"@lucky/private","version":"0.0.1","private":true}\n')

    expect(releaseFamily('lucky').members(root).map(entry => entry.name)).toEqual(['@lucky/public'])
  })

  it('rejects a member outside the lucky package names', () => {
    const root = temporaryRoot()
    write(join(root, 'packages/core/other/package.json'), '{"name":"other-pkg","version":"0.0.1"}\n')

    expect(() => releaseFamily('lucky').members(root)).toThrow(/must name an @lucky package/)
  })

  it('rejects a duplicate package name', () => {
    const root = temporaryRoot()
    write(join(root, 'packages/core/left/package.json'), '{"name":"@lucky/dup","version":"0.0.1"}\n')
    write(join(root, 'packages/core/right/package.json'), '{"name":"@lucky/dup","version":"0.0.1"}\n')

    expect(() => releaseFamily('lucky').members(root)).toThrow(/appears twice/)
  })

  it('bumps private lucky workspaces without adding release tags', () => {
    const root = temporaryRoot()
    write(join(root, 'package.json'), '{"version":"0.0.1"}\n')
    write(join(root, 'apps/desktop/package.json'), '{"name":"lucky-live2d","version":"0.0.1","private":true}\n')
    write(join(root, 'packages/client/private-ui/package.json'), '{"name":"@lucky/ui-private","version":"0.0.1","private":true}\n')
    write(join(root, 'plugins/lucky-private/package.json'), '{"name":"@lucky/dsh-private","version":"0.0.1","private":true}\n')
    write(join(root, 'packages/core/unselected/package.json'), '{"name":"@lucky/unselected","version":"0.0.1"}\n')

    const lucky = releaseFamily('lucky')
    const published = member('packages/core/published', '@lucky/published')
    const { planned, version } = planShared(lucky, root, [published], '0.0.2')

    expect(version).toBe('0.0.2')
    expect(planned.map(entry => ({ path: entry.manifestPath, tag: entry.tag }))).toEqual([
      { path: 'package.json', tag: undefined },
      { path: 'packages/core/published/package.json', tag: 'lucky-v0.0.2' },
      { path: 'apps/desktop/package.json', tag: undefined },
      { path: 'packages/client/private-ui/package.json', tag: undefined },
      { path: 'plugins/lucky-private/package.json', tag: undefined },
    ])
  })

  it.each(['0.0.2-alpha.1', '0.0.2-canary.1', '0.0.2-rc.1'])(
    'accepts the explicit lucky prerelease version %s',
    (version) => {
      const root = temporaryRoot()
      write(join(root, 'package.json'), '{"version":"0.0.1"}\n')

      const lucky = releaseFamily('lucky')
      const published = member('packages/core/published', '@lucky/published')
      const plan = planShared(lucky, root, [published], version)

      expect(plan.version).toBe(version)
      expect(plan.planned[1]?.tag).toBe(`lucky-v${version}`)
    },
  )

  it('names one tag for the whole lucky family', () => {
    const lucky = releaseFamily('lucky')
    const cli = member('apps/cli', 'lucky')

    expect(lucky.tagFor(cli)).toBe('lucky-v0.0.1')
    expect(lucky.tagPrefixFor(cli)).toBe('lucky-v')
  })

  it('assigns prereleases to the next dist-tag and releases to latest', () => {
    const lucky = releaseFamily('lucky')

    expect(lucky.distTagForVersion('0.0.2-rc.1')).toBe('next')
    expect(lucky.distTagForVersion('0.0.2')).toBeUndefined()
  })

  it('rejects a family whose members disagree on the shared version', () => {
    const lucky = releaseFamily('lucky')
    const members = [member('apps/cli', 'lucky'), { ...member('apps/web', '@lucky/web'), version: '0.0.2' }]

    expect(() => { lucky.verifyVersions(members) }).toThrow(/must share one version/)
    expect(() => { lucky.verifyVersions(members.slice(0, 1)) }).not.toThrow()
  })

  it('publishes a dependency before its consumer, and orders ties by name', () => {
    const lucky = releaseFamily('lucky')
    const members = [
      member('packages/a/consumer', '@lucky/consumer', { dependencies: { '@lucky/library': 'workspace:^' } }),
      member('packages/a/library', '@lucky/library'),
      member('packages/a/zebra', '@lucky/zebra'),
    ]

    expect(lucky.publishOrder(members).order.map(entry => entry.name)).toEqual([
      '@lucky/library',
      '@lucky/consumer',
      '@lucky/zebra',
    ])
  })

  it('orders around a dependency cycle and reports the edge it left unordered', () => {
    const lucky = releaseFamily('lucky')
    const members = [
      member('packages/a/left', '@lucky/left', { dependencies: { '@lucky/right': 'workspace:^' } }),
      member('packages/a/right', '@lucky/right', { dependencies: { '@lucky/left': 'workspace:^' } }),
    ]

    // Lucky's workspace carries deliberate cycles (`ignoreWorkspaceCycles`): no
    // order can honour every edge, so the acyclic edges hold and the violated
    // cyclic edge is reported.
    const plan = lucky.publishOrder(members)
    expect(plan.order.map(entry => entry.name)).toEqual([
      '@lucky/left',
      '@lucky/right',
    ])
    expect(plan.droppedDependencyEdges).toEqual([
      { consumer: '@lucky/left', dependency: '@lucky/right' },
    ])
    expect(plan.droppedPeerEdges).toEqual([])
  })

  it('publishes a peer before its consumer', () => {
    const lucky = releaseFamily('lucky')
    const members = [
      member('packages/a/consumer', '@lucky/consumer', { peerDependencies: { '@lucky/zebra': 'workspace:^' } }),
      member('packages/a/zebra', '@lucky/zebra'),
    ]

    // Name order alone would place the consumer first; the peer edge moves it.
    expect(lucky.publishOrder(members).order.map(entry => entry.name)).toEqual([
      '@lucky/zebra',
      '@lucky/consumer',
    ])
  })

  it('orders around a peer cycle rather than refusing to publish, and reports the edge it dropped', () => {
    const lucky = releaseFamily('lucky')
    const members = [
      member('packages/a/left', '@lucky/left', { peerDependencies: { '@lucky/right': 'workspace:^' } }),
      member('packages/a/right', '@lucky/right', { peerDependencies: { '@lucky/left': 'workspace:^' } }),
    ]

    // Sibling packages declare each other as peers, and npm treats an unmet peer
    // as a warning, so this pair has to publish rather than fail the release.
    const plan = lucky.publishOrder(members)
    expect(plan.order.map(entry => entry.name)).toEqual([
      '@lucky/right',
      '@lucky/left',
    ])
    // One of the two edges has to give, and which one it is belongs in the log.
    expect(plan.droppedPeerEdges).toEqual([
      { consumer: '@lucky/right', peer: '@lucky/left' },
    ])
  })

  it('honours an install edge even when a peer cycle surrounds it', () => {
    const lucky = releaseFamily('lucky')
    const members = [
      member('packages/a/base', '@lucky/base', { peerDependencies: { '@lucky/consumer': 'workspace:^' } }),
      member('packages/a/consumer', '@lucky/consumer', {
        dependencies: { '@lucky/base': 'workspace:^' },
        peerDependencies: { '@lucky/base': 'workspace:^' },
      }),
    ]

    // The install edge is absolute: base publishes first, and the peer edge that
    // would reverse it is the one dropped.
    const plan = lucky.publishOrder(members)
    expect(plan.order.map(entry => entry.name)).toEqual([
      '@lucky/base',
      '@lucky/consumer',
    ])
    expect(plan.droppedPeerEdges).toEqual([
      { consumer: '@lucky/base', peer: '@lucky/consumer' },
    ])
  })

  it('refuses an order that would publish a consumer before a dependency it installs', () => {
    const lucky = releaseFamily('lucky')
    const members = [
      member('packages/a/alpha', '@lucky/alpha', { peerDependencies: { '@lucky/bravo': 'workspace:^' } }),
      member('packages/a/bravo', '@lucky/bravo', { peerDependencies: { '@lucky/charlie': 'workspace:^' } }),
      member('packages/a/charlie', '@lucky/charlie', { dependencies: { '@lucky/alpha': 'workspace:^' } }),
    ]

    // A cycle of two peer edges closed by one install edge: dropping a peer edge
    // would order this, and the traversal drops the install edge instead. That
    // order would publish charlie before the alpha it installs, so it is refused
    // here rather than published.
    expect(() => { lucky.publishOrder(members) }).toThrow(/no publish order honours @lucky\/charlie -> @lucky\/alpha/)
  })

  it('ignores devDependencies when ordering', () => {
    const lucky = releaseFamily('lucky')
    const members = [
      member('packages/a/alpha', '@lucky/alpha', { devDependencies: { '@lucky/zebra': 'workspace:^' } }),
      member('packages/a/zebra', '@lucky/zebra'),
    ]

    // A dev dependency is absent from the published package, so it must not move
    // the consumer behind it.
    expect(lucky.publishOrder(members).order.map(entry => entry.name)).toEqual([
      '@lucky/alpha',
      '@lucky/zebra',
    ])
  })

  it('drives the installed entry of the family', () => {
    expect(releaseFamily('lucky').installedEntry).toEqual({ packageName: 'lucky', binPath: 'lib/bin.js' })
  })

  it('rejects an unknown family identifier', () => {
    expect(() => { releaseFamily('dsh') }).toThrow(/unknown release family/)
  })
})
