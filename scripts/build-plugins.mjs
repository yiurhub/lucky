/** Build every workspace lib the runtime loads by package name: the dsh
 *  plugins (@lucky/dsh-*) and the shared packages (@lucky/tools, …).
 *  Each target's `src/index.ts` becomes `lib/index.js`, one module per source
 *  file, with every bare specifier left as a module edge — the host resolves
 *  them from node_modules, so a shared package, a plugin and the backend all
 *  read the same instance of it. No bundling. */
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';
import { build } from 'vite';
import fg from 'fast-glob';

// Repo root, resolved from this file so the script runs from any cwd
// (root package.json and apps/cli scripts both invoke it).
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// The Live2D tools are the desktop app's module — it owns the stage, and the
// pet renderer imports it directly. The packed backend ships only the server
// dist plus these lib dirs, never the desktop tree, so lucky-tools has the file
// compiled into its lib (rolldown mirrors an out-of-root module under the
// plugin's own lib) rather than a file edge out of the bundle. Its own
// `@lucky/tools` import is a bare specifier, so it stays a module edge
// here and resolves the same way the plugins' imports do.
const targets = [
  // Every plugin lib and every package lib. A glob, not a hand-kept list: a new
  // package is built the moment its source lands.
  ...fg.sync('plugins/*', { onlyDirectories: true }).filter((d) => existsSync(join(root, d, 'src/index.ts'))),
  ...fg
    .sync('packages/*/*', { onlyDirectories: true })
    .filter((d) => fg.sync('src/**/*.ts', { cwd: join(root, d) }).length > 0)
    // A package whose exports map names no `lib/` is a browser source the
    // renderer's own vite compiles from `src/`; bundling it here would emit
    // artifacts nothing reads and cannot resolve its `.tsx` or its CSS.
    .filter((d) => exportsTargetsLib(join(root, d))),
];

// A package that ships a build declares `lib/` in its exports map; one that
// does not is consumed as source by the renderer's bundler.
function exportsTargetsLib(dir) {
  const manifest = join(dir, 'package.json')
  if (!existsSync(manifest)) return false
  return readFileSync(manifest, 'utf-8').includes('lib/')
}

// Optional single-target filter: `node scripts/build-plugins.mjs lucky-skill`
// rebuilds one lib without touching the others. `--watch` keeps every target
// rebuilt on source change instead (the libs half of `pnpm dev:web`; dsh's own
// dev loop is a watch build, not a dev server).
const argv = process.argv.slice(2);
const watch = argv.includes('--watch');
const only = argv.find((arg) => !arg.startsWith('--'));

/** Remove lib files a previous build emitted that this build no longer emits.
 *  Deletion happens only after the new files are in place, so a running dsh
 *  HMR watcher never resolves a half-rebuilt lib (UNLOADABLE_DEPENDENCY). */
function pruneStaleLib(libDir, rel, emitted) {
  for (const entry of readdirSync(join(libDir, rel), { withFileTypes: true })) {
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) pruneStaleLib(libDir, next, emitted);
    else if (!emitted.has(next)) rmSync(join(libDir, next), { force: true });
  }
}

for (const target of only ? targets.filter((t) => t.endsWith(`/${only}`)) : targets) {
  const dir = join(root, target);

  const result = await build({
    // Standalone invocation: never pick up a vite.config.* from cwd, and
    // treat the plugin folder as the project root so outDir stays local.
    configFile: false,
    publicDir: false,
    root: dir,
    clearScreen: false,
    logLevel: 'warn',

    // Ignore tsconfig paths integration: resolving workspace aliases would
    // inline server modules into the lib and fork the runtime identity.
    // Unresolvable specifiers stay external.
    resolve: { tsconfigPaths: false },

    build: {
      outDir: 'lib',
      // Never empty the lib dir before rebuilding: the backend's dsh HMR
      // resolves these files while `pnpm build` runs, and deleting them opens
      // a window where a plugin import fails (cc-switch dropped out of the
      // registry). Files are overwritten in place; stale ones are pruned after
      // the build settles.
      emptyOutDir: false,
      target: 'node22',
      minify: false,
      sourcemap: false,
      // `--watch`: keep this target rebuilt on source change (the rollup
      // watcher; it rebuilds without re-emptying the lib dir).
      ...(watch ? { watch: {} } : {}),
      // Node-oriented build: keeps node builtins external and, crucially,
      // leaves `process.env.NODE_ENV` untouched (the client pipeline would
      // statically replace it).
      ssr: true,
      rollupOptions: {
        // A package exposes subpaths too (`./*.js` in its exports map), so every
        // source is an entry: preserveModules then emits one file per module and
        // a subpath import resolves against the built lib. A plugin is loaded by
        // its package entry alone and keeps that single entry.
        input: target.startsWith('packages/')
          ? Object.fromEntries(
              fg.sync('src/**/*.ts', { cwd: dir }).map((rel) => [rel.slice(4, -3), join(dir, rel)])
            )
          : join(dir, 'src/index.ts'),
        // Unbundled ESM: every relative module is emitted one-to-one, and
        // every bare specifier — @deepseek-ai/*, lucky sources, node:*
        // builtins — stays an external module edge. The host resolves them
        // from the healed profile closure ($DSH_HOME/profiles/node_modules),
        // so schemastery/cordis keep a single runtime identity.
        // (Official packages get this for free in the pnpm workspace.)
        external: (id) => !id.startsWith('\0') && !id.startsWith('.') && !isAbsolute(id),
        output: {
          format: 'es',
          // One-to-one file emission, imports stay imports.
          preserveModules: true,
          preserveModulesRoot: join(dir, 'src'),
          entryFileNames: '[name].js',
        },
      },
    },
  });

  if (!watch) {
    const outputs = Array.isArray(result) ? result : [result];
    const emitted = new Set();
    for (const out of outputs) {
      if (out && typeof out === 'object' && 'output' in out && Array.isArray(out.output)) {
        for (const item of out.output) emitted.add(item.fileName.replaceAll('\\', '/'));
      }
    }
    pruneStaleLib(join(dir, 'lib'), '', emitted);
  }

  console.log(`built ${target}/lib`);
}
