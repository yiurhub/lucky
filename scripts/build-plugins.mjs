/** Build the lucky src plugins (@lucky/dsh-loop, -tools, -permissions,
 *  -knowledge, -effort, -mcp, -memory, -scheduler, -skill, -llm) following the
 *  official dsh two-stage pipeline:
 *  tsc emits lib/types/*.js (NodeNext-resolvable), tsdown repackages that
 *  into the runtime lib/index.js. Plugins keep their lucky-source imports
 *  as real module edges — the host resolves them from lucky's own install
 *  (healProfilesModuleFallback symlinks the app closure into
 *  $DSH_HOME/profiles/node_modules), so there is exactly one QueryEngine /
 *  tool-registry instance. No bundling. */
import { build } from "tsdown";

const plugins = [
  "lucky-loop",
  "lucky-tools",
  "lucky-permissions",
  "lucky-knowledge",
  "lucky-effort",
  "lucky-mcp",
  "lucky-memory",
  "lucky-scheduler",
  "lucky-skill",
  "lucky-llm",
];

for (const p of plugins) {
  await build({
    entry: [`plugins/${p}/src/index.ts`],
    outDir: `plugins/${p}/lib`,
    format: "esm",
    platform: "node",
    target: "node22",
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
  });
  console.log(`built plugins/${p}/lib`);
}
