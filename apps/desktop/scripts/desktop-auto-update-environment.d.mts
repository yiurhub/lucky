/** The Desktop update deployment selected by `LUCKY_DESKTOP_AUTO_UPDATE_ENV`. */
export type DesktopAutoUpdateEnvironment = 'test' | 'production'

/** One supported release target's update directory name. */
export type DesktopAutoUpdateTarget = 'mac-arm64' | 'mac-x64' | 'win-x64'

/** Where one release target's feed lives and what to call its directory. */
export interface DesktopAutoUpdateConfig {
  readonly environment: DesktopAutoUpdateEnvironment
  readonly channel: 'nightly' | 'stable'
  readonly target: DesktopAutoUpdateTarget
  readonly origin: string
  readonly publicUrl: string
  readonly keyPrefix: string
  readonly binaryKeyPrefix: string
}

/** Packaged Desktop update source: configured server feed or GitHub Releases. */
export type DesktopUpdateSource = 'default' | 'github'

/** GitHub Releases publication settings for one release target. */
export interface DesktopGithubUpdateConfig {
  readonly source: 'github'
  readonly channel: 'nightly' | 'stable'
  readonly target: DesktopAutoUpdateTarget
  readonly owner: string
  readonly repo: string
  readonly slug: string
  /** Every GitHub update source in check order; the first is the publish target. */
  readonly repos: readonly string[]
  readonly releaseType: 'prerelease' | 'release'
  readonly feedChannel: 'nightly' | 'latest'
  readonly publicUrl: string
}

/** The feed location plus the private COS destination it is uploaded to. */
export interface DesktopUploadConfig extends DesktopAutoUpdateConfig {
  readonly bucket: string
  readonly secretIdEnvName: string
  readonly secretKeyEnvName: string
}

/** Environment variable that selects the update deployment. */
export const DESKTOP_AUTO_UPDATE_ENV: string

/**
 * Resolve the update deployment, defaulting local release work to test.
 * @param env - Packaging or upload environment.
 * @returns Validated deployment name.
 */
export function resolveDesktopAutoUpdateEnvironment(env: NodeJS.ProcessEnv): DesktopAutoUpdateEnvironment

/**
 * Resolve one supported platform and architecture to its update directory.
 * @param platform - Target Node.js platform.
 * @param arch - Target Node.js architecture.
 * @returns Update target directory.
 */
export function resolveDesktopAutoUpdateTarget(platform: NodeJS.Platform, arch: string): DesktopAutoUpdateTarget

/**
 * Return the local completion record filename for one packaged target.
 * @param target - Supported release target.
 * @returns Filename stored beside electron-builder artifacts.
 */
export function desktopBuildRecordFilename(target: DesktopAutoUpdateTarget): string

/**
 * Name the fixed installer object shared by uploading and cache refresh.
 * @param target - Supported Desktop target.
 * @returns Fixed download filename.
 */
export function desktopLatestInstallerFilename(target: DesktopAutoUpdateTarget): string

/**
 * Resolve the packaged update channel, defaulting omitted local settings to nightly.
 * @param env - Packaging settings.
 * @returns Validated channel.
 */
export function resolveDesktopUpdateChannel(env: NodeJS.ProcessEnv): 'nightly' | 'stable'

/**
 * Return the electron-builder channel metadata filename for an application version.
 * @param version - Desktop semantic version.
 * @param platform - Target platform.
 * @param channel - Selected channel; omitted means nightly.
 * @returns Channel metadata filename emitted for the target.
 */
export function desktopUpdateMetadataFilename(version: string, platform: NodeJS.Platform, channel?: 'nightly' | 'stable'): string

/** Environment variable selecting the packaged update source. */
export const DESKTOP_UPDATE_SOURCE_ENV: string

/** Environment variable naming the GitHub repository (`owner/repo`) for the `github` source. */
export const DESKTOP_GITHUB_REPO_ENV: string

/** Environment variable listing multiple GitHub update sources (`owner/repo`,
 *  comma- or space-separated; the first is the publish target). */
export const DESKTOP_GITHUB_REPOS_ENV: string

/**
 * Resolve the packaged update source, defaulting omitted settings to `default`.
 * @param env - Packaging settings.
 * @returns Validated update source.
 */
export function resolveDesktopUpdateSource(env: NodeJS.ProcessEnv): DesktopUpdateSource

/**
 * Resolve every GitHub repository the `github` update source checks, in check order.
 * @param env - Packaging settings.
 * @returns Validated owner/repo pairs; the first is the publish target.
 */
export function resolveDesktopGithubRepos(env: NodeJS.ProcessEnv): Array<{ owner: string; repo: string; slug: string }>

/**
 * Resolve the primary GitHub repository (the publish target) used by the `github` update source.
 * @param env - Packaging settings.
 * @returns Validated owner/repo pair and slug.
 */
export function resolveDesktopGithubRepo(env: NodeJS.ProcessEnv): { owner: string; repo: string; slug: string }

/**
 * Resolve GitHub Releases publication settings for one release target.
 * @param env - Packaging settings.
 * @param platform - Target Node.js platform.
 * @param arch - Target Node.js architecture.
 * @returns Resolved GitHub update configuration.
 */
export function resolveDesktopGithubUpdateConfig(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  arch: string,
): DesktopGithubUpdateConfig

/**
 * Resolve the public updater URL for one release target.
 * @param env - Packaging or upload environment.
 * @param platform - Target Node.js platform.
 * @param arch - Target Node.js architecture.
 * @returns Resolved updater configuration.
 */
export function resolveDesktopAutoUpdateConfig(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  arch: string,
): DesktopAutoUpdateConfig

/**
 * Resolve the public updater URL and private COS destination for one upload target.
 * @param env - Upload environment.
 * @param platform - Target Node.js platform.
 * @param arch - Target Node.js architecture.
 * @returns Resolved upload configuration.
 */
export function resolveDesktopUploadConfig(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  arch: string,
): DesktopUploadConfig

/**
 * Read a required nonempty deployment setting.
 * @param env Packaging or upload settings.
 * @param name Setting name included in missing-value diagnostics.
 * @returns Trimmed setting value.
 */
export function requiredEnvironmentValue(env: NodeJS.ProcessEnv, name: string): string
