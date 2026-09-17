/** Materialize the complete packaging runtime before electron-builder packs it:
 *  the backend tree it ships as `resources/backend` (the app package, its
 *  production closure, the composition overlay) and the Electron app's own
 *  dependency closure. Packaging assembles nothing — the installer ships
 *  exactly what this script staged and verified, so a missing or unrunnable
 *  piece fails here instead of on the user's first launch. */

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BACKEND_RUNTIME_FILES, DESKTOP_APP_ROOT, DESKTOP_BUILD_PATHS } from './build-paths.mjs';

const MONOREPO_ROOT = resolve(DESKTOP_APP_ROOT, '..', '..');
const PLUGINS_ROOT = join(MONOREPO_ROOT, 'plugins');
const BACKEND = DESKTOP_BUILD_PATHS.backend;
const APP = DESKTOP_BUILD_PATHS.app;
const DEPLOY = DESKTOP_BUILD_PATHS.deploy;
const appDependencies = Object.keys(JSON.parse(readFileSync(join(DESKTOP_APP_ROOT, 'package.json'), 'utf8')).dependencies ?? {});

/** Package files no runtime path reads — package-manager metadata and
 *  build-time artefacts (dsh desktop's runtime-file policy). */
const NO_RUNTIME_USE = new Set(['.bin', '.pnpm', '.modules.yaml', '.pnpm-workspace-state-v1.json']);

/** Why one file in a shipped closure is not part of the runtime, or undefined
 *  when it must ship — dsh desktop's runtime-file policy, including its
 *  per-package rules for packages that bundle every platform's natives or
 *  their own test fixtures. The target is the build host, which is what pnpm
 *  resolved the closure for. `rel` is relative to the closure's node_modules,
 *  nested package containers included. */
function runtimeExclusion(rel) {
  const parts = rel.split('/');
  if (parts.some((part) => NO_RUNTIME_USE.has(part))) return 'package-manager metadata';
  const file = parts.at(-1) ?? '';
  if (/\.(?:[cm]?[jt]s|css)\.map$/.test(file)) return 'source map';
  if (/\.d\.[cm]?ts$/.test(file)) return 'TypeScript declaration';
  if (/\.tsbuildinfo$/.test(file)) return 'TypeScript build cache';
  const packageParts = parts.slice(parts.lastIndexOf('node_modules') + 1);
  const nameParts = packageParts[0]?.startsWith('@') ? 2 : 1;
  const name = packageParts.slice(0, nameParts).join('/');
  const entry = packageParts.slice(nameParts).join('/');
  if (name === 'node-pty' && entry.startsWith('prebuilds/')) {
    const platform = packageParts[nameParts + 1];
    if (platform !== undefined && platform !== `${process.platform}-${process.arch}`) return 'node-pty other platform';
    if (file.endsWith('.pdb')) return 'node-pty debug symbols';
  }
  if (name === '@mixmark-io/domino' && (entry === 'test' || entry.startsWith('test/'))) return 'Domino test fixtures';
  if (name === '@koromix/koffi-win32-x64' && entry === 'win32_x64/koffi.lib') return 'Koffi import library';
  return undefined;
}

/** Drop every entry the shipped tree has no use for, in place. */
function prune(dir, rel = '') {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const relative = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (runtimeExclusion(relative) !== undefined) {
      rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
      continue;
    }
    if (entry.isDirectory()) prune(path, relative);
  }
}

/** Windows keeps handles on a tree it has just written (the store copy, a
 *  real-time scanner), so moving a whole closure can fail transiently — retry
 *  rather than fail the build. Deletes retry inside fs itself. */
async function move(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 150));
    }
  }
}

/** Resolve one package's production closure with pnpm itself, into the build
 *  root's transient deploy dir. The workspace root's node_modules is not a
 *  substitute for either consumer: it carries the other package's and the
 *  toolchain's dependencies, and every platform's binaries, none of which they
 *  load. */
function deployClosure(filter) {
  rmSync(DEPLOY, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  mkdirSync(DEPLOY, { recursive: true });
  execFileSync('pnpm', ['--filter', filter, 'deploy', DEPLOY, '--prod'], {
    cwd: MONOREPO_ROOT,
    stdio: 'inherit',
    shell: true,
  });
}

/** The backend runtime tree. The app package gets ONE home — under node_modules
 *  — so the plugins' bare `lucky/dist/*` import resolves by ordinary node
 *  lookup, the spawn entry and the profile's heal anchor name the same
 *  package.json, and no file ships twice. `plugins/` above it carries the
 *  overlay whose file the boot walks up for. */
async function stageBackend() {
  deployClosure('lucky');
  rmSync(BACKEND, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  mkdirSync(BACKEND, { recursive: true });
  await move(join(DEPLOY, 'node_modules'), join(BACKEND, 'node_modules'));
  const app = join(BACKEND, 'node_modules', 'lucky');
  mkdirSync(app, { recursive: true });
  for (const name of ['package.json', 'dist', 'public']) {
    await move(join(DEPLOY, name), join(app, name));
  }
  // The model seed is a dev convenience; a bundled install ships no default
  // model and the app installs one on demand.
  rmSync(join(app, 'public', 'live2d'), { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  const overlay = join(BACKEND, 'plugins', 'lucky-bundle');
  mkdirSync(overlay, { recursive: true });
  cpSync(join(PLUGINS_ROOT, 'lucky-bundle', 'cordis.patch.yml'), join(overlay, 'cordis.patch.yml'));
  prune(join(BACKEND, 'node_modules'));
  rmSync(DEPLOY, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
}

/** The Electron app's own closure. The main process externalizes its
 *  dependencies — pino's worker and the native STT addon cannot be bundled —
 *  so they ship beside the app build rather than being resolved out of the
 *  workspace install, which the packer cannot read. */
async function stageApp() {
  deployClosure('lucky-live2d');
  rmSync(APP, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  mkdirSync(APP, { recursive: true });
  await move(join(DEPLOY, 'node_modules'), join(APP, 'node_modules'));
  prune(join(APP, 'node_modules'));
  rmSync(DEPLOY, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
}

/** Fail loud on anything the packaged app would trip over: every path the
 *  backend boot reads, every composition row the overlay mounts (a plugin the
 *  deploy dropped would otherwise surface as a dead dsh boot), and every
 *  dependency the main process left external. */
function verify() {
  for (const rel of BACKEND_RUNTIME_FILES) {
    if (!existsSync(join(BACKEND, rel))) throw new Error(`staged backend is missing ${rel}`);
  }
  const overlay = readFileSync(join(BACKEND, 'plugins', 'lucky-bundle', 'cordis.patch.yml'), 'utf8');
  for (const [, name] of overlay.matchAll(/^\s+name:\s*'([^']+)'/gm)) {
    if (!existsSync(join(BACKEND, 'node_modules', ...name.split('/')))) {
      throw new Error(`staged backend cannot resolve the ${name} row`);
    }
  }
  for (const name of appDependencies) {
    if (!existsSync(join(APP, 'node_modules', ...name.split('/')))) {
      throw new Error(`staged app closure is missing the ${name} dependency`);
    }
  }
}

await stageBackend();
await stageApp();
verify();
console.log(`packaging runtime staged at ${DESKTOP_BUILD_PATHS.root}`);
