import { describe, expect, it, vi } from 'vitest'
import type { AppUpdater } from 'electron-updater'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import {
  installDesktopGithubSources,
  parseDesktopGithubSource,
  pickNewestGithubSource,
  type DesktopGithubSource,
  type GitHubSourceProvider,
} from 'lucky-live2d/updates/electron-updater/github-providers.js'

type GithubUpdateInfo = Awaited<ReturnType<GitHubSourceProvider['getLatestVersion']>>

function release(version: string): GithubUpdateInfo {
  return { version, tag: `v${version}`, files: [], path: '', sha512: '', releaseDate: '' } as object as GithubUpdateInfo
}

interface FakeProvider extends GitHubSourceProvider {
  readonly source: DesktopGithubSource
  readonly headers: Array<Record<string, string> | null>
  readonly runtimeOptions: ProviderRuntimeOptions
}

function fakeUpdater() {
  let baseCalls = 0
  const baseProvider = { setRequestHeaders() {}, getLatestVersion: async () => release('0.0.0'), resolveFiles: () => [] }
  const updater = {
    app: { whenReady: async () => undefined },
    stagingUserIdPromise: { value: Promise.resolve('staging-uuid') },
    createProviderRuntimeOptions: () => ({ isUseMultipleRangeRequest: false, platform: 'win32', executor: {} }) as object as ProviderRuntimeOptions,
    computeFinalHeaders: (headers: Record<string, string>) => ({ ...headers, 'x-test': '1' }),
    getUpdateInfoAndProvider: async () => {
      baseCalls += 1
      return { info: release('0.0.0'), provider: baseProvider }
    },
  }
  return { updater: updater as object as AppUpdater, baseCalls: () => baseCalls }
}

function providerFactory(versions: Record<string, string | Error>) {
  const providers: FakeProvider[] = []
  const create = (source: DesktopGithubSource, runtimeOptions: ProviderRuntimeOptions): GitHubSourceProvider => {
    const headers: Array<Record<string, string> | null> = []
    const provider: FakeProvider = {
      source,
      headers,
      runtimeOptions,
      setRequestHeaders(value) { headers.push(value as Record<string, string> | null) },
      async getLatestVersion() {
        const result = versions[source.slug]
        if (result instanceof Error) throw result
        if (result === undefined) throw new Error(`no published versions for ${source.slug}`)
        return release(result)
      },
      resolveFiles: () => [],
    }
    providers.push(provider)
    return provider
  }
  return { create, providers }
}

describe('multi-repository GitHub update sources', () => {
  it('checks every repository and returns the newest release with its provider', async () => {
    const { updater, baseCalls } = fakeUpdater()
    const { create, providers } = providerFactory({
      'owner/a': '1.2.0-nightly.2',
      'owner/b': '1.2.0-nightly.5',
      'owner/c': '1.1.0',
    })
    installDesktopGithubSources(updater, async () => ['owner/a', 'owner/b', 'owner/c'], create)
    const owner = updater as object as { getUpdateInfoAndProvider(): Promise<{ info: GithubUpdateInfo; provider: GitHubSourceProvider }> }
    const result = await owner.getUpdateInfoAndProvider()
    expect(result.info.version).toBe('1.2.0-nightly.5')
    expect(result.provider).toBe(providers[1])
    expect(baseCalls()).toBe(0)
    expect(providers.map(provider => provider.source.slug)).toEqual(['owner/a', 'owner/b', 'owner/c'])
    for (const provider of providers) {
      expect(provider.headers).toEqual([{ 'x-user-staging-id': 'staging-uuid', 'x-test': '1' }])
      expect(provider.runtimeOptions.isUseMultipleRangeRequest).toBe(false)
    }
  })

  it('ignores a failing source while another repository answers', async () => {
    const { updater } = fakeUpdater()
    const { create, providers } = providerFactory({
      'owner/a': new Error('rate limited'),
      'owner/b': '2.0.0',
    })
    installDesktopGithubSources(updater, async () => ['owner/a', 'owner/b'], create)
    const owner = updater as object as { getUpdateInfoAndProvider(): Promise<{ info: GithubUpdateInfo; provider: GitHubSourceProvider }> }
    const result = await owner.getUpdateInfoAndProvider()
    expect(result.info.version).toBe('2.0.0')
    expect(result.provider).toBe(providers[1])
  })

  it('rethrows the single failure when the only source fails', async () => {
    const { updater } = fakeUpdater()
    const { create } = providerFactory({ 'owner/a': new Error('latest release missing') })
    installDesktopGithubSources(updater, async () => ['owner/a'], create)
    const owner = updater as object as { getUpdateInfoAndProvider(): Promise<unknown> }
    await expect(owner.getUpdateInfoAndProvider()).rejects.toThrow('latest release missing')
  })

  it('reports every failure when no repository answers', async () => {
    const { updater } = fakeUpdater()
    const { create } = providerFactory({
      'owner/a': new Error('rate limited'),
      'owner/b': new Error('not found'),
    })
    installDesktopGithubSources(updater, async () => ['owner/a', 'owner/b'], create)
    const owner = updater as object as { getUpdateInfoAndProvider(): Promise<unknown> }
    await expect(owner.getUpdateInfoAndProvider()).rejects.toThrow('desktop update: no GitHub update source answered (rate limited; not found)')
  })

  it('leaves the stock single-source path when the manifest lists no repository', async () => {
    const { updater, baseCalls } = fakeUpdater()
    const { create, providers } = providerFactory({})
    installDesktopGithubSources(updater, async () => [], create)
    const owner = updater as object as { getUpdateInfoAndProvider(): Promise<{ info: GithubUpdateInfo }> }
    const result = await owner.getUpdateInfoAndProvider()
    expect(result.info.version).toBe('0.0.0')
    expect(baseCalls()).toBe(1)
    expect(providers).toEqual([])
  })

  it('rejects an invalid packaged repository slug', async () => {
    const { updater } = fakeUpdater()
    const { create } = providerFactory({})
    installDesktopGithubSources(updater, async () => ['not-a-slug'], create)
    const owner = updater as object as { getUpdateInfoAndProvider(): Promise<unknown> }
    await expect(owner.getUpdateInfoAndProvider()).rejects.toThrow('desktop update: invalid GitHub repository')
    expect(() => parseDesktopGithubSource('owner/../repo')).toThrow('desktop update: invalid GitHub repository')
  })

  it('picks the highest semver across candidates and skips invalid versions', () => {
    const base = { setRequestHeaders() {}, resolveFiles: () => [] } as object as GitHubSourceProvider
    const candidate = (slug: string, version: string) => ({ ...parseDesktopGithubSource(slug), info: release(version), provider: base })
    const best = pickNewestGithubSource([
      candidate('o/a', '2.0.0-nightly.1'),
      candidate('o/b', '1.9.9'),
      candidate('o/c', '2.0.0'),
      candidate('o/d', 'not-semver'),
    ])
    expect(best?.slug).toBe('o/c')
    expect(pickNewestGithubSource([])).toBeUndefined()
  })
})
