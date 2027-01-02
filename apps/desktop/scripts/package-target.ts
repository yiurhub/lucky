/** Package one Desktop release target: build the app, stage the runtime and
 *  the closures, then hand the packed tree to electron-builder (dsh desktop's
 *  `package-target`). The invocation and its environment live here rather than
 *  in a shell one-liner, so the binary mirror and the OS trust store apply the
 *  same way from cmd, bash and pwsh. */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { desktopTargetBuildPaths, electronAppDir, resolveDesktopBuildTarget } from './desktop-build-paths.mjs'
import {
  desktopBuildRecordFilename,
  resolveDesktopAutoUpdateConfig,
  resolveDesktopGithubUpdateConfig,
  resolveDesktopUpdateSource,
} from './desktop-auto-update-environment.mjs'
import { desktopBuildCommitEnvironment, readDesktopBuildCommit, resolveDesktopBuildCommit } from './desktop-build-commit.mjs'
import { resolveDesktopBuildVersion, validateDesktopBuildVersion } from './desktop-build-version.mjs'
import { loadDesktopPackageEnvironment } from './desktop-package-environment.mjs'

const APP_ROOT = resolve(import.meta.dirname, '..')
const MONOREPO_ROOT = resolve(APP_ROOT, '..', '..')

/** Release targets supported by the update publication pipeline. */
export type DesktopPackageTargetName = 'mac-arm64' | 'mac-x64' | 'win-x64'

interface PackageTarget {
  name: DesktopPackageTargetName | 'linux-x64'
  platform: 'darwin' | 'win32' | 'linux'
  arch: 'arm64' | 'x64'
  builderPlatform: '--mac' | '--win' | '--linux'
  builderArch: '--arm64' | '--x64'
}

const TARGETS: Record<string, PackageTarget> = {
  'win-x64': { name: 'win-x64', platform: 'win32', arch: 'x64', builderPlatform: '--win', builderArch: '--x64' },
  'mac-arm64': {
    name: 'mac-arm64',
    platform: 'darwin',
    arch: 'arm64',
    builderPlatform: '--mac',
    builderArch: '--arm64',
  },
  'mac-x64': { name: 'mac-x64', platform: 'darwin', arch: 'x64', builderPlatform: '--mac', builderArch: '--x64' },
  'linux-x64': {
    name: 'linux-x64',
    platform: 'linux',
    arch: 'x64',
    builderPlatform: '--linux',
    builderArch: '--x64',
  },
}

/** The signing and upload environment never reaches the build steps — a
 *  certificate path or a store secret has no business in a compile. */
const WINDOWS_SIGNING_ENV_PREFIX = 'LUCKY_DESKTOP_WINDOWS_'

/** Drop every Windows signing variable from an environment. */
export function withoutWindowsSigningEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !name.startsWith(WINDOWS_SIGNING_ENV_PREFIX)))
}

/** electron-builder's environment: the target selection plus, for an unsigned
 *  Windows build, every automatic signing discovery switched off. */
export function desktopElectronBuilderEnvironment(
  environment: NodeJS.ProcessEnv,
  unsigned: boolean,
): NodeJS.ProcessEnv {
  const selected: NodeJS.ProcessEnv = { ...environment, LUCKY_DESKTOP_UNSIGNED: unsigned ? '1' : '0' }
  // The bundled NSIS decoder cannot extract 7-Zip's automatic ARM64-filtered entries.
  if (environment.LUCKY_DESKTOP_TARGET_PLATFORM === 'win32') selected.ELECTRON_BUILDER_7Z_FILTER = 'BCJ'
  if (!unsigned) return selected
  return {
    ...Object.fromEntries(
      Object.entries(withoutWindowsSigningEnvironment(selected)).filter(([name]) => !/^(?:WIN_)?CSC_/iu.test(name)),
    ),
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    LUCKY_DESKTOP_UNSIGNED: '1',
  }
}

/** Resolve a target name against the host that must build it — there is no
 *  cross-compilation, and a mismatch is a wasted build rather than an error to
 *  discover at pack time. */
export function resolvePackageTarget(name: string, hostPlatform = process.platform, hostArch = process.arch): PackageTarget {
  if (!Object.hasOwn(TARGETS, name)) throw new Error(`desktop package: unknown target ${name}`)
  const target = TARGETS[name]
  if (target.platform === 'win32' && (hostPlatform !== 'win32' || hostArch !== 'x64')) {
    throw new Error('desktop package: win-x64 requires a Windows x64 build host')
  }
  if (target.platform === 'darwin' && hostPlatform !== 'darwin') {
    throw new Error(`desktop package: ${name} requires a macOS build host`)
  }
  if (target.platform === 'linux' && hostPlatform !== 'linux') {
    throw new Error(`desktop package: ${name} requires a Linux build host`)
  }
  if (target.arch === 'arm64' && hostArch !== 'arm64') {
    throw new Error(`desktop package: ${name} requires an ${target.arch} build host`)
  }
  return target
}

export interface PackageInvocation {
  target: PackageTarget
  directory: boolean
  prepareOnly: boolean
  unsigned: boolean
  /** Validate the invocation without building anything (dsh's `--check`). */
  check: boolean
  /** Build identifier to publish under, when this build does not publish the product version. */
  requestedBuildVersion: string | undefined
}

/** Parse `electron-builder`-style arguments: an optional target name and the
 *  packaging flags. With no target, the host's own. */
export function parsePackageInvocation(
  argv: readonly string[],
  hostPlatform = process.platform,
  hostArch = process.arch,
): PackageInvocation {
  // `pnpm run <script> -- --build-version x` forwards the separator itself;
  // filter it so parseArgs never treats the option as a target.
  const args = argv.filter(argument => argument !== '--')
  const valueFlags = new Set(['--build-version'])
  const positionals: string[] = []
  const flags = new Set<string>()
  let requestedBuildVersion: string | undefined
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (!argument.startsWith('--')) {
      positionals.push(argument)
      continue
    }
    if (!valueFlags.has(argument)) {
      flags.add(argument)
      continue
    }
    const value = args.at(index + 1)
    if (value === undefined || value.startsWith('--') || value.trim() === '') {
      throw new Error(`desktop package: ${argument} requires a value`)
    }
    requestedBuildVersion = value.trim()
    index += 1
  }
  if (positionals.length > 1) throw new Error('desktop package: expected at most one target')
  const directory = flags.has('--dir')
  const prepareOnly = flags.has('--prepare-only')
  const unsigned = flags.has('--unsigned')
  const check = flags.has('--check')
  const name = positionals[0] ?? resolveDesktopBuildTarget(process.env, hostPlatform, hostArch)
  const target = resolvePackageTarget(name, hostPlatform, hostArch)
  // The unsigned path disables signing discovery outright, which only Windows
  // has (dsh's rule, kept at parse time so a wrong flag pair fails before a
  // build rather than at pack time).
  if (unsigned && target.name !== 'win-x64') throw new Error('desktop package: --unsigned requires win-x64')
  if (unsigned && prepareOnly) throw new Error('desktop package: --unsigned cannot use --prepare-only')
  return { target, directory, prepareOnly, unsigned, check, requestedBuildVersion }
}

/** The electron-builder argument list for one target. Publishing is always
 *  `never`: an installer is built to be uploaded deliberately, not as a side
 *  effect of packing it. */
export function electronBuilderArguments(target: PackageTarget, directory: boolean): readonly string[] {
  return [
    'exec',
    'electron-builder',
    '--config',
    // Absolute: the config is loaded relative to --projectDir, which is the
    // staged app dir outside this tree.
    resolve(APP_ROOT, 'electron-builder.config.mjs'),
    // Pack from the staged, dependency-free app dir — never from this workspace
    // project, whose pnpm collector walks the whole monorepo.
    '--projectDir',
    electronAppDir(target.name),
    target.builderPlatform,
    target.builderArch,
    '--publish',
    'never',
    ...(directory ? ['--dir'] : []),
  ]
}

/** Run a pnpm script through the invoking package manager. */
function runPnpm(args: readonly string[], env: NodeJS.ProcessEnv, cwd = APP_ROOT): Promise<void> {
  const entry = process.env.npm_execpath
  if (entry === undefined || entry === '') throw new Error('desktop package: invoke this script through pnpm')
  const runsOnNode = /\.(?:c|m)?js$/u.test(entry)
  return new Promise((resolvePromise, reject) => {
    const child = spawn(runsOnNode ? process.execPath : entry, runsOnNode ? [entry, ...args] : args, {
      cwd,
      env,
      stdio: 'inherit',
    })
    child.once('close', (code) => {
      if (code === 0) resolvePromise()
      else reject(new Error(`pnpm ${args.join(' ')} exited ${String(code)}`))
    })
    child.once('error', reject)
  })
}

/** Mirror-host + system-CA environment every electron-builder run needs: the
 *  winCodeSign/nsis helpers and the Electron dist come from the domestic
 *  mirror, and the system CA covers the corporate TLS path they otherwise time
 *  out on. A `set X=Y&&` prefix in a package script reaches nothing — pnpm runs
 *  scripts through a POSIX shell. */
function builderEnvironment(environment: NodeJS.ProcessEnv, unsigned: boolean): NodeJS.ProcessEnv {
  return {
    ...desktopElectronBuilderEnvironment(environment, unsigned),
    ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/',
    ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/',
    // rc.4's dependency closure is large enough that electron-builder's
    // node-module scan exhausts V8's default ~4GB heap while resolving the
    // app's workspace packages out of the hoisted install.
    NODE_OPTIONS: '--use-system-ca --max-old-space-size=8192',
  }
}

function packageVersion(path: string, label: string): string {
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }
  if (typeof manifest.version !== 'string' || manifest.version === '') {
    throw new Error(`desktop package: ${label} has no version`)
  }
  return manifest.version
}

function writeReleaseRecord(
  target: PackageTarget,
  environment: NodeJS.ProcessEnv,
  artifactsRoot: string,
): void {
  if (target.name === 'linux-x64') throw new Error('desktop package: linux-x64 has no update release record')
  const desktopVersion = packageVersion(join(APP_ROOT, 'package.json'), 'desktop package')
  const luckyVersion = packageVersion(join(MONOREPO_ROOT, 'package.json'), 'lucky package')
  if (desktopVersion !== luckyVersion) {
    throw new Error(`desktop package: desktop version ${desktopVersion} does not match lucky version ${luckyVersion}`)
  }
  const buildVersion = resolveDesktopBuildVersion(environment, luckyVersion)
  const packaged = resolveDesktopBuildCommit(environment)
  const source = resolveDesktopUpdateSource(environment)
  const destination = source === 'github'
    ? (() => {
      const update = resolveDesktopGithubUpdateConfig(environment, target.platform, target.arch)
      return { source: 'github', githubRepo: update.slug, githubRepos: update.repos, channel: update.channel, publicUrl: update.publicUrl }
    })()
    : (() => {
      const update = resolveDesktopAutoUpdateConfig(environment, target.platform, target.arch)
      return { source: 'default', environment: update.environment, channel: update.channel, publicUrl: update.publicUrl }
    })()
  const recordPath = join(artifactsRoot, desktopBuildRecordFilename(target.name))
  const temporaryPath = `${recordPath}.tmp`
  writeFileSync(temporaryPath, `${JSON.stringify({
    schemaVersion: 1,
    target: target.name,
    version: buildVersion,
    ...destination,
    // Upload reads this to tag the commit a production release was packaged from.
    ...packaged === undefined ? {} : { commit: packaged.commit, dirty: packaged.dirty },
  }, null, 2)}\n`)
  renameSync(temporaryPath, recordPath)
}

async function main(): Promise<void> {
  const invocation = parsePackageInvocation(process.argv.slice(2))
  const { target } = invocation
  if (invocation.check) {
    // Everything the build would validate about the invocation has already
    // run: the target exists, the host can build it, and the flag pair is
    // legal. Nothing is staged and no credential is touched.
    process.stdout.write(
      `desktop package: ${target.name} invocation valid on ${process.platform}/${process.arch}; nothing was built or signed
`,
    )
    return
  }
  const buildPaths = desktopTargetBuildPaths(target.name)
  const environment = loadDesktopPackageEnvironment(target.platform)
  const productVersion = packageVersion(join(APP_ROOT, 'package.json'), 'desktop package')
  if (invocation.requestedBuildVersion !== undefined) {
    environment.LUCKY_DESKTOP_BUILD_VERSION = validateDesktopBuildVersion(invocation.requestedBuildVersion, productVersion)
  }
  const buildVersion = resolveDesktopBuildVersion(environment, productVersion)
  environment.LUCKY_DESKTOP_BUILD_VERSION = buildVersion
  Object.assign(environment, desktopBuildCommitEnvironment(readDesktopBuildCommit(MONOREPO_ROOT)))
  // The build steps run without any signing or upload credential in scope.
  const buildEnv = withoutWindowsSigningEnvironment(environment)
  const targetEnv: NodeJS.ProcessEnv = {
    ...buildEnv,
    LUCKY_DESKTOP_TARGET_PLATFORM: target.platform,
    LUCKY_DESKTOP_TARGET_ARCH: target.arch,
  }

  mkdirSync(buildPaths.root, { recursive: true })
  await runPnpm(['run', 'build'], buildEnv, MONOREPO_ROOT)
  await runPnpm(['exec', 'tsx', 'scripts/prepare-runtime.ts'], targetEnv)
  await runPnpm(['exec', 'tsx', 'scripts/prepare-package.ts'], targetEnv)
  if (invocation.prepareOnly) return

  const outputDir = invocation.unsigned
    ? join(buildPaths.root, 'unsigned-artifacts')
    : buildPaths.artifacts
  rmSync(outputDir, { recursive: true, force: true })
  const entry = process.env.npm_execpath
  if (entry === undefined || entry === '') throw new Error('desktop package: invoke this script through pnpm')
  const args = electronBuilderArguments(target, invocation.directory)
  const runsOnNode = /\.(?:c|m)?js$/u.test(entry)
  const result = spawnSync(runsOnNode ? process.execPath : entry, runsOnNode ? [entry, ...args] : args, {
    cwd: APP_ROOT,
    env: builderEnvironment(targetEnv, invocation.unsigned),
    stdio: 'inherit',
  })
  if (result.status !== 0) throw new Error(`desktop package: electron-builder exited ${String(result.status)}`)

  const expected = join(buildPaths.artifacts, target.name === 'win-x64' ? 'win-unpacked' : '')
  if (invocation.directory && expected !== '' && !existsSync(expected)) {
    throw new Error(`desktop package: ${expected} was not produced`)
  }
  if (!invocation.directory && !invocation.unsigned) {
    writeReleaseRecord(target, targetEnv, buildPaths.artifacts)
  }
  console.log(`desktop package: ${target.name} written to ${outputDir}`)
}

await main().catch((error: unknown) => {
  // Staging only: the downloads dir is the shared, content-stable cache (the
  // pinned Node archive), and wiping it turns a failed build into a re-download.
  rmSync(join(APP_ROOT, '.build', 'targets'), { recursive: true, force: true })
  throw error
})
