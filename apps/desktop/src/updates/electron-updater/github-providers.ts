/** Multi-repository GitHub update sources: every packaged repository is checked
 *  through electron-updater's GitHubProvider and the newest applicable release
 *  wins. Each provider reads the updater's channel and prerelease flags, so
 *  stable/nightly mapping and download URLs stay the library's. */

import type { OutgoingHttpHeaders } from 'node:http'
import type { AppUpdater } from 'electron-updater'
import { GitHubProvider } from 'electron-updater/out/providers/GitHubProvider.js'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import type { UpdateInfo } from 'builder-util-runtime'
import { gt, valid } from 'semver'

type GithubUpdateInfo = Awaited<ReturnType<GitHubProvider['getLatestVersion']>>

/** The provider members the multi-source check calls. */
export interface GitHubSourceProvider {
  setRequestHeaders(value: OutgoingHttpHeaders | null): void
  getLatestVersion(): Promise<GithubUpdateInfo>
  resolveFiles(updateInfo: GithubUpdateInfo): ReturnType<GitHubProvider['resolveFiles']>
}

/** One repository resolved from a validated `owner/repo` slug. */
export interface DesktopGithubSource {
  readonly slug: string
  readonly owner: string
  readonly repo: string
}

/** A release answered by one source, paired with the provider that can download it. */
export interface GitHubSourceCandidate extends DesktopGithubSource {
  readonly info: GithubUpdateInfo
  readonly provider: GitHubSourceProvider
}

type DesktopGithubUpdater = {
  readonly app: { whenReady(): Promise<void> }
  readonly stagingUserIdPromise: { readonly value: Promise<string> }
  createProviderRuntimeOptions(): ProviderRuntimeOptions
  computeFinalHeaders(headers: Record<string, string>): OutgoingHttpHeaders
  getUpdateInfoAndProvider(): Promise<{ info: UpdateInfo; provider: GitHubSourceProvider }>
}

/**
 * Parse a validated `owner/repo` slug.
 * @param slug - Packaged repository slug.
 * @returns Owner and repository names.
 */
export function parseDesktopGithubSource(slug: string): DesktopGithubSource {
  const parts = slug.split('/')
  if (parts.length !== 2
    || parts.some(part => part === '.' || part === '..' || !/^[A-Za-z0-9_.-]+$/u.test(part))) {
    throw new Error(`desktop update: invalid GitHub repository ${JSON.stringify(slug)}`)
  }
  return { slug, owner: parts[0], repo: parts[1] }
}

/**
 * Choose the newest valid release across sources (semver order, prereleases included).
 * @param candidates - Releases answered by the sources.
 * @returns The newest candidate, or undefined when none carries a valid version.
 */
export function pickNewestGithubSource(candidates: readonly GitHubSourceCandidate[]): GitHubSourceCandidate | undefined {
  let best: GitHubSourceCandidate | undefined
  for (const candidate of candidates) {
    if (valid(candidate.info.version) === null) continue
    if (best === undefined || gt(candidate.info.version, best.info.version)) best = candidate
  }
  return best
}

/**
 * Install multi-source GitHub detection on an updater: `getUpdateInfoAndProvider`
 * checks every packaged repository concurrently and returns the newest
 * release together with the provider of the repository that answered it.
 * An empty repository list leaves the stock single-repository path untouched.
 * @param updater - Target AppUpdater whose httpExecutor is already configured.
 * @param readRepos - Samples the packaged GitHub sources (`owner/repo`).
 * @param createProvider - Provider factory for one source; injected by tests.
 */
export function installDesktopGithubSources(
  updater: AppUpdater,
  readRepos: () => Promise<readonly string[]>,
  createProvider: (source: DesktopGithubSource, runtimeOptions: ProviderRuntimeOptions) => GitHubSourceProvider =
    (source, runtimeOptions) =>
      new GitHubProvider({ provider: 'github', owner: source.owner, repo: source.repo }, updater, runtimeOptions),
): void {
  const owner = updater as object as DesktopGithubUpdater
  const baseGetUpdateInfoAndProvider = owner.getUpdateInfoAndProvider.bind(owner)
  owner.getUpdateInfoAndProvider = async () => {
    await owner.app.whenReady()
    const slugs = await readRepos()
    if (slugs.length === 0) return baseGetUpdateInfoAndProvider()
    const runtimeOptions = owner.createProviderRuntimeOptions()
    const stagingUserId = await owner.stagingUserIdPromise.value
    const sources = slugs.map(slug => parseDesktopGithubSource(slug))
    const results = await Promise.allSettled(sources.map(async (source) => {
      const provider = createProvider(source, runtimeOptions)
      provider.setRequestHeaders(owner.computeFinalHeaders({ 'x-user-staging-id': stagingUserId }))
      return { ...source, info: await provider.getLatestVersion(), provider } satisfies GitHubSourceCandidate
    }))
    const candidates: GitHubSourceCandidate[] = []
    const failures: unknown[] = []
    for (const result of results) {
      if (result.status === 'fulfilled') candidates.push(result.value)
      else failures.push(result.reason)
    }
    const best = pickNewestGithubSource(candidates)
    if (best !== undefined) return { info: best.info, provider: best.provider }
    const [only] = failures
    if (failures.length === 1) throw only
    const details = failures.map(error => error instanceof Error ? error.message : String(error)).join('; ')
    throw new Error(`desktop update: no GitHub update source answered (${details})`)
  }
}
