/** Select file-owned release settings without changing the caller's environment. */

import { readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { parseEnv } from 'node:util'

const APP_ROOT = resolve(import.meta.dirname, '..')
const SHARED_SETTING = /^(?:LUCKY_DESKTOP_(?:AUTO_UPDATE_ENV|UPDATE_SOURCE|UPDATE_GITHUB_REPO|UPDATE_GITHUB_REPOS|UPDATE_CHANNEL|BUILD_VERSION|BUILD_COMMIT|BUILD_DIRTY)|DOWNLOAD_(?:TEST|PROD)_(?:ORIGIN|RELEASE_ID|COS_BUCKET|COS_SECRET_ID|COS_SECRET_KEY|EO_ZONE_ID))$/u
// Machine presets are public configuration: COS buckets, credentials and EO
// zones stay in the local upload path or the credential launcher.
const PUBLIC_SETTING = /^(?:LUCKY_DESKTOP_(?:AUTO_UPDATE_ENV|UPDATE_SOURCE|UPDATE_GITHUB_REPO|UPDATE_GITHUB_REPOS|UPDATE_CHANNEL)|DOWNLOAD_(?:TEST|PROD)_(?:ORIGIN|RELEASE_ID))$/u
const AMBIENT_RELEASE_SETTING = /^(?:LUCKY_DESKTOP_(?:AUTO_UPDATE_ENV|UPDATE_SOURCE|UPDATE_GITHUB_REPO|UPDATE_GITHUB_REPOS|UPDATE_CHANNEL|BUILD_VERSION|BUILD_COMMIT|BUILD_DIRTY)|DOWNLOAD_(?:TEST|PROD)_(?:ORIGIN|RELEASE_ID|COS_BUCKET|COS_SECRET_ID|COS_SECRET_KEY|EO_ZONE_ID))$/iu

/**
 * Load the target dotenv (or a machine preset when LUCKY_PACKAGING_PRESET selects one),
 * otherwise keep the caller's environment. File-owned release settings replace ambient
 * release settings so two deployments never mix; presets whitelist public settings only.
 * @param {'win32' | 'darwin' | 'linux'} platform Target platform.
 * @param {NodeJS.ProcessEnv} environment Parent environment, retained for unrelated build tools.
 * @param {string} appRoot Desktop application directory holding the target dotenv.
 * @returns {NodeJS.ProcessEnv} Isolated environment with the selected release settings.
 */
export function loadDesktopPackageEnvironment(platform, environment = process.env, appRoot = APP_ROOT) {
  const files = { win32: '.env.windows', linux: '.env.linux', darwin: '.env.macos' }
  if (!Object.hasOwn(files, platform)) throw new Error(`Unsupported Desktop packaging platform: ${platform}`)
  const preset = environment.LUCKY_PACKAGING_PRESET
  let path = join(appRoot, files[platform])
  if (preset !== undefined) {
    if (preset !== 'test' && preset !== 'production') throw new Error('desktop package: preset must be test or production')
    const root = environment.LUCKY_PACKAGING_CONFIG_DIR
    if (!root || !isAbsolute(root)) throw new Error('desktop package: LUCKY_PACKAGING_CONFIG_DIR must be an absolute directory')
    path = join(root, 'presets', `${preset}.env`)
  }
  let contents
  try {
    contents = readFileSync(path, 'utf8')
  } catch {
    if (preset !== undefined) {
      throw new Error(`desktop package: cannot read ${path}; copy the packaging preset example into the machine configuration directory`)
    }
    return { ...environment }
  }
  let settings
  try {
    settings = parseEnv(contents.replace(/^\uFEFF/u, ''))
  } catch {
    // Parser diagnostics can contain credential-bearing input.
    throw new Error(`desktop package: invalid dotenv syntax in ${path}`)
  }
  const accepts = preset === undefined ? SHARED_SETTING : PUBLIC_SETTING
  for (const name of Object.keys(settings)) {
    if (!accepts.test(name)) {
      throw new Error(`desktop package: unsupported setting ${name} in ${path}; use the platform template`)
    }
    if (settings[name].includes('\0')) throw new Error(`desktop package: ${name} cannot contain a NUL character`)
  }
  if (preset !== undefined && settings.LUCKY_DESKTOP_AUTO_UPDATE_ENV !== preset) {
    throw new Error('desktop package: preset deployment must match its name')
  }
  return {
    ...Object.fromEntries(Object.entries(environment).filter(([name]) => !AMBIENT_RELEASE_SETTING.test(name))),
    ...settings,
    ...(preset === undefined ? {} : { LUCKY_PACKAGING_PRESET: preset }),
  }
}
