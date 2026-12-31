/** Resolve the Desktop auto-update channel, source and its destination
 *  (the configured Tencent COS server feed or GitHub Releases).
 *
 *  dsh desktop's `desktop-auto-update-environment`, with the two names that are
 *  Lucky's: the selector variable carries Lucky's prefix, and both deployments
 *  read their origin from the environment — dsh hardcodes its production origin,
 *  and Lucky has no published download domain to hardcode yet. */

import { valid } from 'semver'

/** Environment variable that selects the Desktop update deployment. */
export const DESKTOP_AUTO_UPDATE_ENV = 'LUCKY_DESKTOP_AUTO_UPDATE_ENV'

/** Environment variable selecting the packaged update source: `default` (configured server feed) or `github` (GitHub Releases). */
export const DESKTOP_UPDATE_SOURCE_ENV = 'LUCKY_DESKTOP_UPDATE_SOURCE'

/** Environment variable naming the GitHub repository (`owner/repo`) for the `github` update source. */
export const DESKTOP_GITHUB_REPO_ENV = 'LUCKY_DESKTOP_UPDATE_GITHUB_REPO'

/** Environment variable listing multiple GitHub update sources (`owner/repo`, comma- or space-separated; the first is the publish target). */
export const DESKTOP_GITHUB_REPOS_ENV = 'LUCKY_DESKTOP_UPDATE_GITHUB_REPOS'

/** GitHub repository lucky publishes desktop releases to when the environment does not override it. */
const DEFAULT_GITHUB_REPO = 'yiurhub/lucky'

/**
 * Resolve the channel embedded in the installer; omitted local settings default to nightly.
 * @param {NodeJS.ProcessEnv} env Packaging or upload settings.
 * @returns {'nightly' | 'stable'} Validated channel.
 */
export function resolveDesktopUpdateChannel(env) {
  const channel = env.LUCKY_DESKTOP_UPDATE_CHANNEL || 'nightly'
  if (channel !== 'nightly' && channel !== 'stable') throw new Error('desktop auto-update: invalid update channel')
  return channel
}

/**
 * Name the fixed installer object shared by uploading and cache refresh.
 * @param {'mac-arm64' | 'mac-x64' | 'win-x64'} target Supported Desktop target.
 * @returns {string} Fixed download filename.
 */
export function desktopLatestInstallerFilename(target) {
  if (!UPDATE_TARGETS.has(target)) throw new Error(`desktop upload: unsupported target ${target}`)
  const windows = target === 'win-x64'
  return `lucky-latest-${windows ? 'windows' : 'macos'}-${target === 'mac-arm64' ? 'arm64' : 'x64'}.${windows ? 'exe' : 'dmg'}`
}

const UPDATE_ENVIRONMENTS = {
  test: {
    originEnvName: 'DOWNLOAD_TEST_ORIGIN',
    bucketEnvName: 'DOWNLOAD_TEST_COS_BUCKET',
    secretIdEnvName: 'DOWNLOAD_TEST_COS_SECRET_ID',
    secretKeyEnvName: 'DOWNLOAD_TEST_COS_SECRET_KEY',
  },
  production: {
    originEnvName: 'DOWNLOAD_PROD_ORIGIN',
    bucketEnvName: 'DOWNLOAD_PROD_COS_BUCKET',
    secretIdEnvName: 'DOWNLOAD_PROD_COS_SECRET_ID',
    secretKeyEnvName: 'DOWNLOAD_PROD_COS_SECRET_KEY',
  },
}

const UPDATE_TARGETS = new Set(['mac-arm64', 'mac-x64', 'win-x64'])

/**
 * Resolve the update deployment, defaulting local release work to test.
 * @param {NodeJS.ProcessEnv} env - Packaging or upload environment.
 * @returns {'test' | 'production'} Validated deployment name.
 */
export function resolveDesktopAutoUpdateEnvironment(env) {
  const value = env[DESKTOP_AUTO_UPDATE_ENV]?.trim() || 'test'
  if (value !== 'test' && value !== 'production') {
    throw new Error(`desktop auto-update: ${DESKTOP_AUTO_UPDATE_ENV} must be "test" or "production"`)
  }
  return value
}

/**
 * Resolve one supported platform and architecture to its update directory.
 * @param {NodeJS.Platform} platform - Target Node.js platform.
 * @param {string} arch - Target Node.js architecture.
 * @returns {'mac-arm64' | 'mac-x64' | 'win-x64'} Update target directory.
 */
export function resolveDesktopAutoUpdateTarget(platform, arch) {
  const os = platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : platform
  const target = `${os}-${arch}`
  if (!UPDATE_TARGETS.has(target)) {
    throw new Error(`desktop auto-update: unsupported target ${target}`)
  }
  return target
}

/**
 * Return the local completion record filename for one packaged target.
 * @param {'mac-arm64' | 'mac-x64' | 'win-x64'} target - Supported release target.
 * @returns {string} Filename stored beside electron-builder artifacts.
 */
export function desktopBuildRecordFilename(target) {
  if (!UPDATE_TARGETS.has(target)) {
    throw new Error(`desktop auto-update: unsupported target ${target}`)
  }
  return `${target}-release.json`
}

/**
 * Return the electron-builder channel metadata filename for an application version.
 * @param {string} version - Desktop semantic version.
 * @param {NodeJS.Platform} platform - Target platform.
 * @param {'nightly' | 'stable'} channel - Selected channel; omitted means nightly.
 * @returns {string} Channel metadata filename emitted for the target.
 */
export function desktopUpdateMetadataFilename(version, platform, channel = 'nightly') {
  if (valid(version) === null) {
    throw new Error(`desktop auto-update: invalid Desktop version ${JSON.stringify(version)}`)
  }
  if (platform !== 'darwin' && platform !== 'win32') {
    throw new Error(`desktop auto-update: unsupported metadata platform ${platform}`)
  }
  resolveDesktopUpdateChannel({ LUCKY_DESKTOP_UPDATE_CHANNEL: channel })
  return `${channel}${platform === 'darwin' ? '-mac' : ''}.yml`
}

/**
 * Read one required release setting without accepting whitespace-only values.
 * @param {NodeJS.ProcessEnv} env - Packaging or upload environment.
 * @param {string} name - Environment variable to read.
 * @returns {string} Trimmed setting.
 */
export function requiredEnvironmentValue(env, name) {
  const value = env[name]?.trim()
  if (value === undefined || value === '') {
    throw new Error(`desktop auto-update: ${name} must be set to a non-empty value`)
  }
  return value
}

/**
 * Normalize an HTTPS origin and reject paths or credentials.
 * @param {string} value - Candidate origin.
 * @param {string} name - Environment variable used in diagnostics.
 * @returns {string} Normalized HTTPS origin without a trailing slash.
 */
function httpsOrigin(value, name) {
  let parsed
  try {
    parsed = new URL(value)
  }
  catch {
    throw new Error(`desktop auto-update: ${name} must be an absolute HTTPS origin`)
  }
  if (parsed.protocol !== 'https:'
    || parsed.username !== ''
    || parsed.password !== ''
    || parsed.pathname !== '/'
    || parsed.search !== ''
    || parsed.hash !== '') {
    throw new Error(`desktop auto-update: ${name} must be an absolute HTTPS origin without a path, credentials, query, or fragment`)
  }
  return parsed.origin
}

/**
 * Resolve the packaged update source.
 * @param {NodeJS.ProcessEnv} env Packaging or upload settings.
 * @returns {'default' | 'github'} Validated update source.
 */
export function resolveDesktopUpdateSource(env) {
  const value = env[DESKTOP_UPDATE_SOURCE_ENV]?.trim() || 'default'
  if (value !== 'default' && value !== 'github') {
    throw new Error(`desktop auto-update: ${DESKTOP_UPDATE_SOURCE_ENV} must be "default" or "github"`)
  }
  return value
}

/**
 * Parse one validated GitHub repository slug.
 * @param {string} slug Candidate `owner/repo`.
 * @param {string} name Environment variable used in diagnostics.
 * @returns {{ owner: string, repo: string, slug: string }} Validated owner/repo pair.
 */
function parseGithubRepoSlug(slug, name) {
  const parts = slug.split('/')
  if (parts.length !== 2
    || parts.some(part => part === '.' || part === '..')
    || !/^[A-Za-z0-9_.-]+$/u.test(parts[0])
    || !/^[A-Za-z0-9_.-]+$/u.test(parts[1])) {
    throw new Error(`desktop auto-update: ${name} must be "owner/repo", got ${JSON.stringify(slug)}`)
  }
  return { owner: parts[0], repo: parts[1], slug }
}

/**
 * Resolve every GitHub repository the `github` update source checks. The first
 * entry is the publish target; the packaged app checks all of them and picks
 * the newest applicable release.
 * @param {NodeJS.ProcessEnv} env Packaging or upload settings.
 * @returns {Array<{ owner: string, repo: string, slug: string }>} Validated repositories, in check order, deduplicated.
 */
export function resolveDesktopGithubRepos(env) {
  const list = env[DESKTOP_GITHUB_REPOS_ENV]?.trim()
  const raw = list
    ? list.split(/[\s,]+/u).filter(Boolean)
    : [env[DESKTOP_GITHUB_REPO_ENV]?.trim() || DEFAULT_GITHUB_REPO]
  if (raw.length === 0) throw new Error(`desktop auto-update: ${DESKTOP_GITHUB_REPOS_ENV} must list at least one "owner/repo"`)
  const repos = []
  const seen = new Set()
  for (const slug of raw) {
    const repo = parseGithubRepoSlug(slug, list ? DESKTOP_GITHUB_REPOS_ENV : DESKTOP_GITHUB_REPO_ENV)
    if (seen.has(repo.slug)) continue
    seen.add(repo.slug)
    repos.push(repo)
  }
  return repos
}

/**
 * Resolve the primary GitHub repository (the publish target) used by the `github` update source.
 * @param {NodeJS.ProcessEnv} env Packaging or upload settings.
 * @returns {{ owner: string, repo: string, slug: string }} Validated owner/repo pair.
 */
export function resolveDesktopGithubRepo(env) {
  return resolveDesktopGithubRepos(env)[0]
}

/**
 * Resolve GitHub Releases publication settings for the `github` update source.
 * Nightly builds publish as prereleases with the `nightly` channel file;
 * stable builds publish as releases with electron-updater's `latest` channel.
 * @param {NodeJS.ProcessEnv} env Packaging settings.
 * @param {NodeJS.Platform} platform Target Node.js platform.
 * @param {string} arch Target Node.js architecture.
 * @returns {{ source: 'github', channel: 'nightly' | 'stable', target: 'mac-arm64' | 'mac-x64' | 'win-x64', owner: string, repo: string, slug: string, repos: string[], releaseType: 'prerelease' | 'release', feedChannel: 'nightly' | 'latest', publicUrl: string }} Resolved GitHub update configuration.
 */
export function resolveDesktopGithubUpdateConfig(env, platform, arch) {
  const channel = resolveDesktopUpdateChannel(env)
  const target = resolveDesktopAutoUpdateTarget(platform, arch)
  const repos = resolveDesktopGithubRepos(env)
  const { owner, repo, slug } = repos[0]
  const nightly = channel === 'nightly'
  return {
    source: 'github',
    channel,
    target,
    owner,
    repo,
    slug,
    repos: repos.map(entry => entry.slug),
    releaseType: nightly ? 'prerelease' : 'release',
    feedChannel: nightly ? 'nightly' : 'latest',
    publicUrl: `https://github.com/${slug}/releases`,
  }
}

/**
 * Resolve the public updater URL and object prefixes for one release target.
 * @param {NodeJS.ProcessEnv} env - Packaging or upload environment.
 * @param {NodeJS.Platform} platform - Target Node.js platform.
 * @param {string} arch - Target Node.js architecture.
 * @returns {{ environment: 'test' | 'production', channel: 'nightly' | 'stable', target: 'mac-arm64' | 'mac-x64' | 'win-x64', origin: string, publicUrl: string, keyPrefix: string, binaryKeyPrefix: string }} Resolved updater configuration.
 * @throws {Error} When the selected deployment lacks a valid HTTPS origin.
 */
export function resolveDesktopAutoUpdateConfig(env, platform, arch) {
  const channel = resolveDesktopUpdateChannel(env)
  const environment = resolveDesktopAutoUpdateEnvironment(env)
  const target = resolveDesktopAutoUpdateTarget(platform, arch)
  const deployment = UPDATE_ENVIRONMENTS[environment]
  const origin = httpsOrigin(requiredEnvironmentValue(env, deployment.originEnvName), deployment.originEnvName)
  const releasePrefix = 'lucky-desk'
  const keyPrefix = `${releasePrefix}/feeds/${target}`
  return {
    environment,
    channel,
    target,
    origin,
    keyPrefix,
    binaryKeyPrefix: `${releasePrefix}/bin/${target}${channel === 'nightly' ? '' : `/${channel}`}`,
    publicUrl: `${origin}/${keyPrefix}/`,
  }
}

/**
 * Resolve the public updater URL and private COS destination for one upload target.
 * @param {NodeJS.ProcessEnv} env - Upload environment.
 * @param {NodeJS.Platform} platform - Target Node.js platform.
 * @param {string} arch - Target Node.js architecture.
 * @returns {{ environment: 'test' | 'production', channel: 'nightly' | 'stable', target: 'mac-arm64' | 'mac-x64' | 'win-x64', origin: string, publicUrl: string, keyPrefix: string, binaryKeyPrefix: string, bucket: string, secretIdEnvName: string, secretKeyEnvName: string }} Resolved upload configuration.
 * @throws {Error} When the selected deployment lacks a required origin or bucket, or the origin is not HTTPS.
 */
export function resolveDesktopUploadConfig(env, platform, arch) {
  const update = resolveDesktopAutoUpdateConfig(env, platform, arch)
  const deployment = UPDATE_ENVIRONMENTS[update.environment]
  return {
    ...update,
    bucket: requiredEnvironmentValue(env, deployment.bucketEnvName),
    secretIdEnvName: deployment.secretIdEnvName,
    secretKeyEnvName: deployment.secretKeyEnvName,
  }
}
