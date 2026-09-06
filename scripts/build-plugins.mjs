/** Build the lucky src plugins (@lucky/dsh-tools, -permissions,
 *  -knowledge, -mcp, -memory, -scheduler, -skill, -llm) following the
 *  official dsh two-stage pipeline:
 *  tsc emits lib/types/*.js (NodeNext-resolvable), tsdown repackages that
 *  into the runtime lib/index.js. Plugins keep their lucky-source imports
 *  as real module edges — the host resolves them from lucky's own install
 *  (healProfilesModuleFallback symlinks the app closure into
 *  $DSH_HOME/profiles/node_modules), so there is exactly one QueryEngine /
 *  tool-registry instance. No bundling. */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { build } from 'tsdown';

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
  await build({
    entry: [join(root, `plugins/${p}/src/index.ts`)],
    outDir: join(root, `plugins/${p}/lib`),
    format: 'esm',
    platform: 'node',
    target: 'node22',
    // Unbundled ESM: one-to-one file emission, imports stay imports.
    bundle: false,
    dts: false,
    sourcemap: false,
    clean: true,
    // Everything from @deepseek-ai/* stays an external specifier — the host
    // resolves it from the healed profile closure ($DSH_HOME/profiles/
    // node_modules), so schemastery/cordis keep a single runtime identity.
    // (Official packages get this for free in the pnpm workspace.)
    external: [/@deepseek-ai\//],
    // Ignore tsconfig paths integration (apps/server maps lucky/dist/* → its
    // dist): resolving that would inline server modules into the lib and
    // fork the runtime identity. Unresolvable specifiers stay external.
    tsconfig: false,
  });
  console.log(`built plugins/${p}/lib`);
}
