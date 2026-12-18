/** electron-builder configuration — declarative only. Every resource it ships
 *  was materialized and verified by `scripts/prepare-package.ts` under the
 *  target's build root, so nothing here reaches into another package's source
 *  tree and no packing step assembles anything (dsh desktop's split: a prepare
 *  script owns the runtime tree, this config only names it). */

import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { faviconPath, iconPath } from '@lucky/assets'
import { BACKEND_RUNTIME_FILES, desktopTargetBuildPaths, electronAppDir, resolveDesktopBuildTarget } from './scripts/desktop-build-paths.mjs'
import { resolveDesktopAutoUpdateConfig, resolveDesktopUpdateChannel } from './scripts/desktop-auto-update-environment.mjs'
import { resolveDesktopBuildCommit } from './scripts/desktop-build-commit.mjs'
import { resolveDesktopBuildVersion } from './scripts/desktop-build-version.mjs'
import { readInstallerLocales, renderInstallerStrings } from './scripts/installer-locales.mjs'
import { installWindowsDirectoryInstaller } from './scripts/windows-directory-installer.mjs'

/** The Electron version the staged app runs on — read from this package's own
 *  devDependency, since the packing project dir is the dependency-free staged
 *  app and cannot answer that question itself. */
const desktopManifest = JSON.parse(readFileSync(join(import.meta.dirname, 'package.json'), 'utf8'))
const electronVersion = String(desktopManifest.devDependencies.electron).replace(/^[^0-9]*/u, '')

/** Build the electron-builder configuration for one release environment. */
export function createElectronBuilderConfig(env = process.env, hostPlatform = process.platform, hostArch = process.arch) {
  if (env.LUCKY_DESKTOP_UNSIGNED !== undefined && !['0', '1'].includes(env.LUCKY_DESKTOP_UNSIGNED)) {
    throw new Error('desktop package: LUCKY_DESKTOP_UNSIGNED must be 0 or 1')
  }
  const unsigned = env.LUCKY_DESKTOP_UNSIGNED === '1'
  const resolvedPlatform = env.LUCKY_DESKTOP_TARGET_PLATFORM ?? hostPlatform
  const resolvedArch = env.LUCKY_DESKTOP_TARGET_ARCH ?? hostArch
  if (unsigned && resolvedPlatform !== 'win32') {
    throw new Error('desktop package: unsigned builds require Windows')
  }
  const buildPaths = desktopTargetBuildPaths(resolveDesktopBuildTarget(env, hostPlatform, hostArch))
  const targetName = resolveDesktopBuildTarget(env, hostPlatform, hostArch)
  // macOS/Linux have no NSIS page to ask for a remote server, so a
  // shell-only artifact is built with the origin baked in. Windows keeps its
  // interactive remote/local choice on the welcome page and always carries the
  // local payload.
  const remoteBaseUrl = env.LUCKY_DESKTOP_REMOTE_BASE_URL?.trim() ?? ''
  if (remoteBaseUrl !== '' && !/^https?:\/\//u.test(remoteBaseUrl)) {
    throw new Error('desktop package: LUCKY_DESKTOP_REMOTE_BASE_URL must be an http(s) URL')
  }
  const remoteShell = resolvedPlatform !== 'win32' && remoteBaseUrl !== ''
  if (resolvedPlatform === 'win32') installWindowsDirectoryInstaller()
  // An installer with no feed can never update itself, so a signed release must
  // say where its channel lives; an unsigned test build carries no feed at all.
  const update = unsigned ? undefined : resolveDesktopAutoUpdateConfig(env, resolvedPlatform, resolvedArch)
  const updateChannel = update?.channel ?? resolveDesktopUpdateChannel(env)
  // electron-builder merges extraMetadata into the packaged manifest, so a
  // build version here reaches artifact names, the update feed, and the
  // installed app.getVersion() the updater compares against.
  const productVersion = JSON.parse(readFileSync(join(import.meta.dirname, 'package.json'), 'utf8')).version
  const buildVersion = resolveDesktopBuildVersion(env, productVersion)
  const packaged = resolveDesktopBuildCommit(env)
  return {
    appId: 'com.lucky.desktop',
    productName: 'Lucky',
    artifactName: `lucky-\${version}-\${os}-\${arch}${remoteShell ? '-remote' : ''}.\${ext}`,
    electronVersion,
    asar: true,
    extraMetadata: {
      luckyDesktopUpdateChannel: updateChannel,
      ...(buildVersion === productVersion ? {} : { version: buildVersion }),
      ...(packaged === undefined ? {} : { luckyBuildCommit: packaged.commit, luckyBuildDirty: packaged.dirty }),
    },
    // The installer UI is compiled and rasterised before NSIS reads it: the
    // native window-frame helper, brand bitmaps and the locale strings file.
    beforeBuild: async () => {
      if (resolvedPlatform !== 'win32') return true
      const installerUi = join(buildPaths.root, 'installer-ui')
      await promisify(execFile)('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        join(import.meta.dirname, 'scripts', 'prepare-windows-installer.ps1'),
        '-OutputDirectory', installerUi,
      ], { windowsHide: true })
      await writeFile(join(installerUi, 'strings.nsh'), renderInstallerStrings(readInstallerLocales()), 'utf8')
      return true
    },
    // A remote shell has no local backend or runtime to stage; only the
    // origin the shell loads and the shell's own files travel.
    beforePack: async () => {
      if (!remoteShell) return true
      await writeFile(join(buildPaths.root, 'remote.json'), JSON.stringify({ remoteBaseUrl }) + '\n', 'utf8')
      return true
    },
    // App build output under files/; packaging artefacts + staging under the
    // target's build root. App art has one home — @lucky/assets — so no icon is
    // copied into this tree; every target names the file it wants.
    // The web application is not this app's to carry: the staged backend
    // closure holds `@lucky/web/dist` and the shell serves it over `lucky-app://`.
    files: [
      'lib/main.js',
      'lib/preload.cjs',
      'package.json',
      // The main process externalizes its runtime dependencies, and the packer
      // cannot resolve them out of the hoisted workspace install — so the staged
      // closure ships beside the app build instead.
      { from: join(buildPaths.app, 'node_modules'), to: 'node_modules' },
    ],
    // A native addon cannot be dlopen'd from inside an asar. The main process
    // lazily imports sherpa-onnx-node (the speech recognizer's prebuilt `.node`
    // and its koffi-style platform library), so those files ship unpacked and
    // the asar loader redirects to `app.asar.unpacked/`.
    asarUnpack: [
      '**/*.{node,dylib,dll,so,exe}',
      '**/*.so.*',
      '**/spawn-helper',
    ],
    directories: {
      // The staged app dir, not this workspace project: electron-builder's pnpm
      // collector walks every workspace package from a project dir inside the
      // monorepo. The app closure still arrives through `files` below.
      app: electronAppDir(targetName),
      output: unsigned ? join(buildPaths.root, 'unsigned-artifacts') : buildPaths.artifacts,
    },
    extraResources: [
      // Self-contained backend spawned by src/backend.ts in packaged
      // builds: the app package + its production closure + the composition
      // overlay, staged as one tree. The closure needs its own row — the packer
      // excludes a source directory's root node_modules.
      ...(remoteShell ? [] : [
        { from: buildPaths.backend, to: 'backend' },
        { from: join(buildPaths.backend, 'node_modules'), to: 'backend/node_modules' },
        // The Node the backend is spawned on — the installer ships its own so a
        // machine without one still runs.
        { from: buildPaths.runtime, to: 'runtime' },
      ]),
      ...(remoteShell ? [{ from: join(buildPaths.root, 'remote.json'), to: 'remote.json' }] : []),
      // Shared app icon (window chrome) — doubles as win.icon below, from the
      // assets package both apps depend on. A window icon must sit outside the
      // asar for nativeImage, so it is copied beside the app.
      { from: faviconPath, to: 'favicon.ico' },
    ],
    win: {
      target: ['nsis'],
      icon: faviconPath,
      forceCodeSigning: false,
    },
    nsis: {
      uninstallDisplayName: '${productName}',
      installerSidebar: join(buildPaths.root, 'installer-ui', 'uninstaller-sidebar.bmp'),
      uninstallerSidebar: join(buildPaths.root, 'installer-ui', 'uninstaller-sidebar.bmp'),
      include: join(import.meta.dirname, 'scripts', 'installer.nsh'),
      oneClick: false,
      // The custom welcome page owns the directory and enforces a per-user
      // install, so the stock mode/directory pages never appear.
      perMachine: false,
      allowElevation: false,
      allowToChangeInstallationDirectory: false,
      installerLanguages: readInstallerLocales().map(locale => locale.id),
      // electron-updater needs a differential target to ship a patch rather
      // than the whole installer for every release.
      differentialPackage: true,
    },
    linux: {
      target: ['AppImage', 'deb'],
      icon: iconPath,
      category: 'Utility',
    },
    mac: {
      target: [
        { target: 'dmg', arch: ['x64', 'arm64'] },
        { target: 'zip', arch: ['x64', 'arm64'] },
      ],
      icon: iconPath,
      category: 'public.app-category.productivity',
    },
    // The channel is named here, not detected from the version: every Lucky
    // release publishes to `nightly`, and `detectUpdateChannel` would rename it
    // to `latest` for a version electron-updater considers stable.
    detectUpdateChannel: false,
    publish: update === undefined ? null : [{ provider: 'generic', url: update.publicUrl, channel: updateChannel }],
    afterPack: async context => {
      // The staged trees were verified before packing; this checks what actually
      // landed in the app, so a mis-declared row cannot ship a backend that
      // cannot boot.
      const resources = context.packager.getResourcesDir(context.appOutDir)
      if (remoteShell) {
        if (!existsSync(join(resources, 'remote.json'))) throw new Error('remote shell is missing remote.json')
        return
      }
      const backend = join(resources, 'backend')
      for (const rel of BACKEND_RUNTIME_FILES) {
        if (!existsSync(join(backend, rel))) throw new Error(`packaged backend is missing ${rel}`)
      }
      const node = join(resources, 'runtime', 'node', process.platform === 'win32' ? 'node.exe' : 'node')
      if (!existsSync(node)) throw new Error('packaged app is missing the bundled Node')
    },
  }
}

export default createElectronBuilderConfig()
