/**
 * Resolve the version one build publishes, which is not always the version the
 * manifests declare.
 *
 * A production release publishes the manifest version. A test build appends a
 * date and sequence number without editing manifests, so one test feed can
 * carry several builds of one product version. GitHub's provider selects
 * nightly releases by their semver prerelease identifier, so GitHub nightly
 * builds on a stable base use the `nightly` field instead of `test`.
 */

import { parse } from 'semver'
import { resolveDesktopUpdateChannel, resolveDesktopUpdateSource } from './desktop-auto-update-environment.mjs'

/** Environment variable that carries the build version through one packaging and upload run. */
export const DESKTOP_BUILD_VERSION_ENV = 'LUCKY_DESKTOP_BUILD_VERSION'

/** Prerelease field that opens a test build's suffix on a stable product version. */
const STABLE_TEST_FIELD = 'test'

/**
 * Parse a version the updater would accept.
 * @param {string} version - Version to read.
 * @param {string} label - Description used in failures.
 * @returns {import('semver').SemVer} The parsed version.
 */
function parseVersion(version, label) {
  const parsed = parse(version, { loose: false })
  if (parsed === null) throw new Error(`desktop build version: ${label} ${version} is not a version`)
  if (parsed.build.length > 0) throw new Error(`desktop build version: ${label} ${version} cannot carry build metadata`)
  return parsed
}

/**
 * The prerelease fields every build version for one product version starts with.
 * @param {import('semver').SemVer} product - Parsed product version.
 * @param {{ channel?: 'nightly' | 'stable', source?: 'default' | 'github' }} options - Update source and channel.
 * @returns {readonly (string | number)[]} Fields a build version must repeat before its date.
 */
function requiredFields(product, options) {
  if (product.prerelease.length > 0) return product.prerelease
  return options.source === 'github' && options.channel === 'nightly' ? ['nightly'] : [STABLE_TEST_FIELD]
}

/**
 * Recognize a numbered nightly relative to an earlier tag on the same train.
 * @param {import('semver').SemVer} build - Candidate build version on the same core.
 * @param {import('semver').SemVer} product - Source manifest version.
 * @returns {boolean | undefined} Verdict for a dated nightly, or undefined for another build version format.
 */
function isAnchoredNightly(build, product) {
  const match = /^(.+)\.(\d{4})(\d{2})(\d{2})\.([^.]+)$/u.exec(build.prerelease.join('.'))
  if (match === null) return undefined
  const [, anchor, year, month, day, sequence] = match
  if (!/^[1-9]\d*$/u.test(sequence)) return false
  if (anchor === STABLE_TEST_FIELD || anchor === 'nightly') return undefined
  if (!/^(?:0|(?:alpha|beta|canary|rc)\.[1-9]\d*)$/u.test(anchor)) return false
  const iso = `${year}-${month}-${day}`
  const date = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return false
  return product.compare(`${product.major}.${product.minor}.${product.patch}-${anchor}`) >= 0
}

/**
 * Validate a product build or a dated nightly derived from a same-core prerelease anchor.
 * @param {string} buildVersion - Version this build publishes.
 * @param {string} productVersion - Version the manifests declare.
 * @param {{ channel?: 'nightly' | 'stable', source?: 'default' | 'github' }} [options] - Update source and channel.
 * @returns {string} The version as semver normalizes it, which is what the artifacts will carry.
 */
export function validateDesktopBuildVersion(buildVersion, productVersion, options = {}) {
  const build = parseVersion(buildVersion, 'build version')
  const product = parseVersion(productVersion, 'product version')
  if (build.version === product.version) return build.version
  if (build.compareMain(product) !== 0) {
    throw new Error(`desktop build version: ${buildVersion} must extend product version ${productVersion}`)
  }
  const required = requiredFields(product, options)
  const extendsProduct = build.prerelease.length > required.length
    && required.every((field, index) => build.prerelease[index] === field)
  const suffix = build.prerelease.slice(required.length).join('.')
  const ciIdentifier = extendsProduct && /^\d{8}\.[1-9]\d*\.[1-9]\d*$/u.test(suffix)
  const accepted = ciIdentifier || (isAnchoredNightly(build, product) ?? extendsProduct)
  if (!accepted) {
    const prefix = desktopBuildVersionPrefix(productVersion, options)
    throw new Error(`desktop build version: ${buildVersion} must extend ${productVersion} as ${prefix}<date>.<sequence> or ${prefix}<date>.<run>.<attempt>`)
  }
  return build.version
}

/**
 * Resolve the version a build publishes.
 * @param {NodeJS.ProcessEnv} env - Packaging or upload environment.
 * @param {string} productVersion - Version the manifests declare.
 * @returns {string} The build version when one is present, otherwise the product version.
 */
export function resolveDesktopBuildVersion(env, productVersion) {
  const buildVersion = env[DESKTOP_BUILD_VERSION_ENV]?.trim()
  if (buildVersion === undefined || buildVersion === '') return productVersion
  return validateDesktopBuildVersion(buildVersion, productVersion, {
    source: resolveDesktopUpdateSource(env),
    channel: resolveDesktopUpdateChannel(env),
  })
}

/**
 * Everything a build version carries before its date, including the trailing separator.
 * @param {string} productVersion - Version the manifests declare.
 * @param {{ channel?: 'nightly' | 'stable', source?: 'default' | 'github' }} [options] - Update source and channel.
 * @returns {string} The prefix shared by every build version of that product version.
 */
export function desktopBuildVersionPrefix(productVersion, options = {}) {
  const product = parseVersion(productVersion, 'product version')
  const [release] = product.version.split('-')
  return `${release}-${requiredFields(product, options).join('.')}.`
}
