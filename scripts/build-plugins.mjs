/** Build the lucky src plugins (@lucky/dsh-loop, -tools, -permissions,
 *  -knowledge, -effort) into single-file ESM bundles.
 *
 *  Why bundle: the dsh loader imports each plugin with Node's native loader
 *  (no tsx), and the plugins import lucky's TypeScript source — raw .ts
 *  fails under strip-only mode (parameter properties) and `.js`-suffixed
 *  specifiers don't exist on disk. esbuild resolves and inlines the lucky
 *  source + deps; @deepseek-ai/* peers stay external (provided by the host's
 *  module closure via healProfilesModuleFallback). */
import { build } from "esbuild";
import { mkdir } from "node:fs/promises";

const plugins = ["lucky-loop", "lucky-tools", "lucky-permissions", "lucky-knowledge", "lucky-effort"];

await mkdir("plugins/dist", { recursive: true });
for (const p of plugins) {
  await build({
    entryPoints: [`plugins/${p}/src/index.ts`],
    outfile: `plugins/${p}/index.js`,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    // The dsh host resolves @deepseek-ai/* from its own module closure —
    // keep them external so there is exactly one runtime instance.
    external: ["@deepseek-ai/*"],
    sourcemap: false,
    logLevel: "warning",
  });
  console.log(`built plugins/${p}/index.js`);
}
