/** Resolve build-owned Desktop paths without sharing mutable state across
 *  release targets (dsh desktop's `desktop-build-paths`). Every path the
 *  packaging pipeline owns lives under one root, per target, so a mac build
 *  never clobbers a win build's staging. */

import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const APP_ROOT = resolve(import.meta.dirname, '..')
const BUILD_ROOT = join(APP_ROOT, '.build')
const SUPPORTED_TARGETS = new Set(['mac-arm64', 'mac-x64', 'win-x64', 'linux-x64'])

/**
 * Resolve the fixed build target selected by a packaging environment.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @param {NodeJS.Platform} hostPlatform - Build-host platform used when no target override exists.
 * @param {string} hostArch - Build-host architecture used when no target override exists.
 * @returns {string} Supported Desktop target name.
 */
export function resolveDesktopBuildTarget(env = process.env, hostPlatform = process.platform, hostArch = process.arch) {
  const platform = env.LUCKY_DESKTOP_TARGET_PLATFORM ?? env.npm_config_platform ?? hostPlatform
  const arch = env.LUCKY_DESKTOP_TARGET_ARCH ?? env.npm_config_arch ?? hostArch
  const os = platform === 'darwin' ? 'mac' : platform === 'win32' || platform === 'win' ? 'win' : platform
  const target = `${os}-${arch}`
  if (!SUPPORTED_TARGETS.has(target)) throw new Error(`desktop build paths: unsupported target ${target}`)
  return target
}

/**
 * Return the mutable preparation and artifact directories owned by one release target.
 * @param {string} target - Supported Desktop target name.
 * @returns {{ root: string, artifacts: string, runtime: string, backend: string, app: string, deploy: string, nodeExtract: string, downloads: string }} Target paths plus the shared immutable download cache.
 */
export function desktopTargetBuildPaths(target) {
  if (!SUPPORTED_TARGETS.has(target)) throw new Error(`desktop build paths: unsupported target ${String(target)}`)
  const root = join(BUILD_ROOT, 'targets', target)
  return {
    root,
    artifacts: join(root, 'artifacts'),
    /** Bundled Node + pnpm the packaged backend runs on. */
    runtime: join(root, 'runtime'),
    /** The backend tree electron-builder ships as `resources/backend`. */
    backend: join(root, 'backend'),
    /** The Electron app's own runtime closure, packed beside the app build. */
    app: join(root, 'app'),
    /** Transient `pnpm deploy` output, assembled into the trees above and removed. */
    deploy: join(root, 'deploy'),
    /** Transient Node archive extraction, wiped after the binary is copied out. */
    nodeExtract: join(root, 'node-extract'),
    downloads: join(BUILD_ROOT, 'downloads'),
  }
}

/**
 * Resolve the paths owned by the target selected in a packaging environment.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @param {NodeJS.Platform} hostPlatform - Build-host platform used when no target override exists.
 * @param {string} hostArch - Build-host architecture used when no target override exists.
 * @returns {ReturnType<typeof desktopTargetBuildPaths>} Selected target paths.
 */
export function resolveDesktopTargetBuildPaths(env = process.env, hostPlatform = process.platform, hostArch = process.arch) {
  return desktopTargetBuildPaths(resolveDesktopBuildTarget(env, hostPlatform, hostArch))
}

/** The project directory electron-builder packs: the app build's `lib/` output
 *  plus a dependency-free package.json. It sits OUTSIDE the pnpm workspace on
 *  purpose — given a workspace project dir, electron-builder's pnpm collector
 *  walks every package in the monorepo and exhausts any heap. */
export function electronAppDir(target) {
  return join(tmpdir(), `lucky-electron-app-${target}`)
}

/** What the packaged backend cannot boot without, relative to the runtime
 *  root: the spawn entry, the profile heal anchor, and the composition overlay
 *  the boot walks up from the app package for. Shared so the prepare step
 *  checks the tree it staged and electron-builder checks the tree it packed. */
export const BACKEND_RUNTIME_FILES = [
  'node_modules/lucky/package.json',
  'node_modules/lucky/lib/bin.js',
  // The default persona's seeded pixel avatar, copied on first persona seed.
  'node_modules/@lucky/persona/assets/default-avatar.png',
  // The web application: the backend serves it as the document, and the shell
  // serves the same tree over `lucky-app://`. One copy, in the backend closure.
  'node_modules/@lucky/web/dist/index.html',
  'plugins/lucky-bundle/cordis.patch.yml',
]

/**
 * Resolve one supported target name to its platform and architecture.
 * @param {string} target - Supported Desktop target name.
 * @returns {{ platform: 'darwin' | 'linux' | 'win32', arch: 'arm64' | 'x64' }} Target platform and architecture.
 */
export function desktopTargetPlatform(target) {
  if (!SUPPORTED_TARGETS.has(target)) throw new Error(`desktop build paths: unsupported target ${String(target)}`)
  const targets = {
    'mac-arm64': { platform: 'darwin', arch: 'arm64' },
    'mac-x64': { platform: 'darwin', arch: 'x64' },
    'win-x64': { platform: 'win32', arch: 'x64' },
    'linux-x64': { platform: 'linux', arch: 'x64' },
  }
  return targets[target]
}
