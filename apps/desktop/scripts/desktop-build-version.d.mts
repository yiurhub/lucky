/** Environment variable that carries the build version through one packaging and upload run. */
export const DESKTOP_BUILD_VERSION_ENV: 'LUCKY_DESKTOP_BUILD_VERSION'

/**
 * Validate a product build or a dated nightly derived from a same-core prerelease anchor.
 * @param buildVersion - Version this build publishes.
 * @param productVersion - Version the manifests declare.
 * @param options - Update source and channel; GitHub nightly builds carry the `nightly` prerelease field.
 * @returns The version as semver normalizes it, which is what the artifacts will carry.
 */
export function validateDesktopBuildVersion(buildVersion: string, productVersion: string, options?: { channel?: 'nightly' | 'stable'; source?: 'default' | 'github' }): string

/**
 * Resolve the version a build publishes.
 * @param env - Packaging or upload environment.
 * @param productVersion - Version the manifests declare.
 * @returns The build version when one is present, otherwise the product version.
 */
export function resolveDesktopBuildVersion(env: NodeJS.ProcessEnv, productVersion: string): string

/**
 * Everything a build version carries before its date, including the trailing separator.
 * @param productVersion - Version the manifests declare.
 * @param options - Update source and channel.
 * @returns The prefix shared by every build version of that product version.
 */
export function desktopBuildVersionPrefix(productVersion: string, options?: { channel?: 'nightly' | 'stable'; source?: 'default' | 'github' }): string
