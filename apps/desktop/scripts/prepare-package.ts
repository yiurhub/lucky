/** Materialize the complete packaging runtime before electron-builder packs
 *  it: the backend tree it ships as `resources/backend` (the app package, its
 *  production closure, the composition overlay) and the Electron app's own
 *  dependency closure. Packaging assembles nothing — the installer ships
 *  exactly what this script staged and verified, so a missing or unrunnable
 *  piece fails here instead of on the user's first launch. */

import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { OPTIONAL_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { BACKEND_RUNTIME_FILES, electronAppDir, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { desktopRuntimeFileExclusion } from './runtime-file-policy.js'

const APP_ROOT = resolve(import.meta.dirname, '..')
const MONOREPO_ROOT = resolve(APP_ROOT, '..', '..')
const PLUGINS_ROOT = join(MONOREPO_ROOT, 'plugins')
const BUILD_PATHS = resolveDesktopTargetBuildPaths()
const BACKEND = BUILD_PATHS.backend
const APP = BUILD_PATHS.app
const DEPLOY = BUILD_PATHS.deploy

const { platform, arch } = targetPlatform()
const target = { platform: platform === 'win' ? 'win32' : platform, arch } as {
  platform: NodeJS.Platform
  arch: string
}

/** The release target's platform and architecture, from the overrides the
 *  path resolver reads — the closure is resolved for the target, never the host. */
function targetPlatform(): { platform: 'darwin' | 'linux' | 'win'; arch: string } {
  const raw = process.env.LUCKY_DESKTOP_TARGET_PLATFORM ?? process.env.npm_config_platform ?? process.platform
  const platform = raw === 'win32' ? 'win' : raw
  const arch = process.env.LUCKY_DESKTOP_TARGET_ARCH ?? process.env.npm_config_arch ?? process.arch
  return { platform: platform as 'darwin' | 'linux' | 'win', arch }
}

const appDependencies = Object.keys(
  (JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as { dependencies?: unknown }).dependencies ?? {},
)

/** Drop every entry the shipped tree has no use for, in place. */
function prune(dir: string, rel = ''): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    const relative = rel === '' ? entry.name : `${rel}/${entry.name}`
    if (desktopRuntimeFileExclusion(relative, target) !== undefined) {
      rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
      continue
    }
    if (entry.isDirectory()) prune(path, relative)
  }
}

/** Windows keeps handles on a tree it has just written (the store copy, a
 *  real-time scanner), so moving a whole closure can fail transiently — retry
 *  rather than fail the build. */
async function move(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to)
      return
    } catch (error) {
      if (attempt >= 10) throw error
      await new Promise(resolve => setTimeout(resolve, attempt * 150))
    }
  }
}

/** Resolve one package's production closure with pnpm itself, into the target's
 *  transient deploy dir. The workspace root's node_modules is not a substitute
 *  for either consumer: it carries the other package's and the toolchain's
 *  dependencies, and every platform's binaries, none of which they load. */
function deployClosure(filter: string): void {
  rmSync(DEPLOY, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
  mkdirSync(DEPLOY, { recursive: true })
  execFileSync('pnpm', ['--filter', filter, 'deploy', DEPLOY, '--prod'], {
    cwd: MONOREPO_ROOT,
    stdio: 'inherit',
    shell: true,
  })
}

/** Packaging profiles. `full` (default) ships every dsh capability; `slim`
 *  drops the optional bundles no shipped composition mounts and the LibreOffice
 *  runtime office-kit imports only when a conversion starts. Opt-in because
 *  those are user-facing features. */
const PACKAGE_PROFILE = process.env.LUCKY_PACKAGE_PROFILE ?? 'full'
if (PACKAGE_PROFILE !== 'full' && PACKAGE_PROFILE !== 'slim') {
  throw new Error('desktop package: LUCKY_PACKAGE_PROFILE must be "full" or "slim"')
}

/** Remove the packages only the slim profile omits. A missing optional bundle
 *  is a supported state — the profile resolver skips a declared-but-absent
 *  dependency — and office-kit reports Kit as unavailable at conversion time. */
function stripSlim(): void {
  const names = [
    '@deepseek-ai/libreoffice-kit',
    '@deepseek-ai/libreoffice-kit-win32-x64',
    ...OPTIONAL_BUNDLES,
  ]
  let removed = 0
  for (const name of names) {
    const dir = join(BACKEND, 'node_modules', ...name.split('/'))
    if (!existsSync(dir)) continue
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
    removed++
  }
  console.log(`slim profile: removed ${removed} optional packages`)
}

/** The backend runtime tree. The app package gets ONE home — under node_modules
 *  — so the plugins' bare `lucky/dist/*` import resolves by ordinary node
 *  lookup, the spawn entry and the profile's heal anchor name the same
 *  package.json, and no file ships twice. `plugins/` above it carries the
 *  overlay whose file the boot walks up for, and `.agents/` above it the
 *  skills the tree carries, which the skill provider roots there too. */
async function stageBackend(): Promise<void> {
  deployClosure('lucky')
  rmSync(BACKEND, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
  mkdirSync(BACKEND, { recursive: true })
  await move(join(DEPLOY, 'node_modules'), join(BACKEND, 'node_modules'))
  const app = join(BACKEND, 'node_modules', 'lucky')
  mkdirSync(app, { recursive: true })
  // No `public/`: the model seed is a dev convenience carried by @lucky/live2d
  // (a bundled install ships no default model and the app installs one on demand).
  for (const name of ['package.json', 'dist']) {
    await move(join(DEPLOY, name), join(app, name))
  }
  const overlay = join(BACKEND, 'plugins', 'lucky-bundle')
  mkdirSync(overlay, { recursive: true })
  cpSync(join(PLUGINS_ROOT, 'lucky-bundle', 'cordis.patch.yml'), join(overlay, 'cordis.patch.yml'))
  // The skills the tree carries, at the depth above the app package the boot
  // walks for — the workspace keeps them there too, so both layouts resolve
  // the same root.
  cpSync(join(MONOREPO_ROOT, '.agents'), join(BACKEND, '.agents'), { recursive: true })
  if (PACKAGE_PROFILE === 'slim') stripSlim()
  prune(join(BACKEND, 'node_modules'))
  rmSync(DEPLOY, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
}

/** The Electron app's own closure. The main process externalizes its
 *  dependencies — pino's worker and the native STT addon cannot be bundled —
 *  so they ship beside the app build rather than being resolved out of the
 *  workspace install, which the packer cannot read. */
async function stageApp(): Promise<void> {
  deployClosure('lucky-live2d')
  rmSync(APP, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
  mkdirSync(APP, { recursive: true })
  await move(join(DEPLOY, 'node_modules'), join(APP, 'node_modules'))
  prune(join(APP, 'node_modules'))
  rmSync(DEPLOY, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 })
}

/** The directory electron-builder packs: the built shell plus a package.json
 *  without dependencies. It lives outside the workspace, so the builder's pnpm
 *  collector never walks the monorepo; the closure still arrives through the
 *  config's `files` row. */
function stageElectronApp(): void {
  const dir = electronAppDir(basename(BUILD_PATHS.root))
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'lib'), { recursive: true })
  copyFileSync(join(APP_ROOT, 'lib', 'main.js'), join(dir, 'lib', 'main.js'))
  copyFileSync(join(APP_ROOT, 'lib', 'preload.cjs'), join(dir, 'lib', 'preload.cjs'))
  const manifest = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    type: manifest.type,
    main: manifest.main,
  }, null, 2)}\n`)
}

/** Fail loud on anything the packaged app would trip over: the bundled Node,
 *  every path the backend boot reads, every composition row the overlay mounts
 *  (a plugin the deploy dropped would otherwise surface as a dead dsh boot),
 *  and every dependency the main process left external. */
function verify(): void {
  const node = join(BUILD_PATHS.runtime, 'node', platform === 'win' ? 'node.exe' : 'node')
  if (!existsSync(node)) throw new Error('staged runtime is missing the Node binary')
  for (const rel of BACKEND_RUNTIME_FILES) {
    if (!existsSync(join(BACKEND, rel))) throw new Error(`staged backend is missing ${rel}`)
  }
  const overlay = readFileSync(join(BACKEND, 'plugins', 'lucky-bundle', 'cordis.patch.yml'), 'utf8')
  for (const [, name] of overlay.matchAll(/^\s+name:\s*'([^']+)'/gm)) {
    if (!existsSync(join(BACKEND, 'node_modules', ...name.split('/')))) {
      throw new Error(`staged backend cannot resolve the ${name} row`)
    }
  }
  for (const name of appDependencies) {
    if (!existsSync(join(APP, 'node_modules', ...name.split('/')))) {
      throw new Error(`staged app closure is missing the ${name} dependency`)
    }
  }
}

await stageBackend()
await stageApp()
stageElectronApp()
verify()
console.log(`packaging runtime staged at ${BUILD_PATHS.root}`)
