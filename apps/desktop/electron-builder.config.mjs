/** electron-builder configuration — declarative only. Every resource it ships
 *  was materialized and verified by `scripts/prepare-package.mjs` under the
 *  build root, so nothing here reaches into another package's source tree and
 *  no packing step assembles anything (the dsh desktop split: a prepare script
 *  owns the runtime tree, this config only names it). */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { faviconPath, iconPath } from '@lucky/assets';
import { BACKEND_RUNTIME_FILES, DESKTOP_BUILD_PATHS } from './scripts/build-paths.mjs';

export default {
  appId: 'com.lucky.desktop',
  productName: 'Lucky',
  asar: true,
  // App build output under files/; packaging artefacts + staging under
  // .desktop-build/. App art has one home — @lucky/assets — so no icon is
  // copied into this tree; every target names the file it wants.
  files: [
    'out/**',
    'package.json',
    // The main process externalizes its runtime dependencies, and the packer
    // cannot resolve them out of the hoisted workspace install — so the staged
    // closure ships beside the app build instead.
    { from: join(DESKTOP_BUILD_PATHS.app, 'node_modules'), to: 'node_modules' },
  ],
  directories: {
    output: DESKTOP_BUILD_PATHS.artifacts,
  },
  extraResources: [
    // Self-contained backend spawned by src/main/backend.ts in packaged
    // builds: the app package + its production closure + the composition
    // overlay, staged as one tree. The closure needs its own row — the packer
    // excludes a source directory's root node_modules.
    { from: DESKTOP_BUILD_PATHS.backend, to: 'backend' },
    { from: join(DESKTOP_BUILD_PATHS.backend, 'node_modules'), to: 'backend/node_modules' },
    // Shared app icon (window chrome) — doubles as win.icon below, from the
    // assets package both apps depend on. A window icon must sit outside the
    // asar for nativeImage, so it is copied beside the app.
    { from: faviconPath, to: 'favicon.ico' },
  ],
  win: {
    target: ['nsis'],
    icon: faviconPath,
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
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
  afterPack: async (context) => {
    // The staged tree was verified before packing; this checks what actually
    // landed in the app, so a mis-declared row cannot ship a backend that
    // cannot boot.
    const backend = join(context.packager.getResourcesDir(context.appOutDir), 'backend');
    for (const rel of BACKEND_RUNTIME_FILES) {
      if (!existsSync(join(backend, rel))) throw new Error(`packaged backend is missing ${rel}`);
    }
  },
};
