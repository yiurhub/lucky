/** Build the lucky src plugins (@lucky/dsh-tools, -permissions,
 *  -knowledge, -mcp, -memory, -scheduler, -skill, -llm) following the
 *  official dsh two-stage pipeline:
 *  tsc emits lib/types/*.js (NodeNext-resolvable), vite repackages that
 *  into the runtime lib/index.js. Plugins keep their lucky-source imports
 *  as real module edges — the host resolves them from lucky's own install
 *  (healProfilesModuleFallback symlinks the app closure into
 *  $DSH_HOME/profiles/node_modules), so there is exactly one QueryEngine /
 *  tool-registry instance. No bundling. */
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';
import { build } from 'vite';

// Repo root, resolved from this file so the script runs from any cwd
// (root package.json and apps/server scripts both invoke it).
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const plugins = [
  'lucky-tools',
  'lucky-permissions',
  'lucky-persona',
  'lucky-knowledge',
  'lucky-mcp',
  'lucky-memory',
  'lucky-skill',
  'lucky-gateway',
  'lucky-tool-mcp',
  'lucky-tool-memory',
  'lucky-tool-persona',
];

// Optional single-plugin filter: `node scripts/build-plugins.mjs lucky-skill`
// rebuilds one plugin without touching the other lib dirs.
const only = process.argv[2];

for (const p of only ? plugins.filter((x) => x === only) : plugins) {
  const dir = join(root, `plugins/${p}`);

  await build({
    // Standalone invocation: never pick up a vite.config.* from cwd, and
    // treat the plugin folder as the project root so outDir stays local.
    configFile: false,
    publicDir: false,
    root: dir,
    clearScreen: false,
    logLevel: 'warn',

    // Ignore tsconfig paths integration (apps/server maps lucky/dist/* → its
    // dist): resolving that would inline server modules into the lib and
    // fork the runtime identity. Unresolvable specifiers stay external.
    resolve: { tsconfigPaths: false },

    build: {
      outDir: 'lib',
      // tsdown `clean: true`
      emptyOutDir: true,
      target: 'node22',
      minify: false,
      sourcemap: false,
      // Node-oriented build: keeps node builtins external and, crucially,
      // leaves `process.env.NODE_ENV` untouched (the client pipeline would
      // statically replace it).
      ssr: true,
      rollupOptions: {
        input: join(dir, 'src/index.ts'),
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

  console.log(`built plugins/${p}/lib`);
}
