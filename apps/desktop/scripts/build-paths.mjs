/** Build-owned paths for the Desktop package — the one owner. The prepare
 *  step and the electron-builder config both read them from here, so no step
 *  invents a directory and every packaging artefact lands under one root
 *  (dsh desktop's `desktop-build-paths` role). There is no per-target fan-out:
 *  the backend closure is resolved by pnpm for the build host, so one run
 *  produces one target's tree. */

import { join, resolve } from 'node:path';

/** The app package itself, the base of every path below. */
export const DESKTOP_APP_ROOT = resolve(import.meta.dirname, '..');

/** Everything the packaging pipeline owns (gitignored). */
export const DESKTOP_BUILD_ROOT = join(DESKTOP_APP_ROOT, '.desktop-build');

export const DESKTOP_BUILD_PATHS = {
  root: DESKTOP_BUILD_ROOT,
  /** Transient `pnpm deploy` output, assembled into the trees below and removed. */
  deploy: join(DESKTOP_BUILD_ROOT, '.deploy'),
  /** The backend runtime tree electron-builder ships as `resources/backend`. */
  backend: join(DESKTOP_BUILD_ROOT, 'backend'),
  /** The Electron app's own runtime closure, packed beside the app build. */
  app: join(DESKTOP_BUILD_ROOT, 'app'),
  /** electron-builder's output root (installer + unpacked tree). */
  artifacts: join(DESKTOP_BUILD_ROOT, 'artifacts'),
};

/** What the packaged backend cannot boot without, relative to the runtime
 *  root: the spawn entry, the profile heal anchor, and the composition overlay
 *  the boot walks up from the app package for. Shared so the prepare step
 *  checks the tree it staged and electron-builder checks the tree it packed. */
export const BACKEND_RUNTIME_FILES = [
  'node_modules/lucky/package.json',
  'node_modules/lucky/dist/index.js',
  'plugins/lucky-bundle/cordis.patch.yml',
];
