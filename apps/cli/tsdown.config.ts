import { defineConfig } from 'tsdown'

/** The lucky CLI ships its command and the `--import` agent-overlay preload.
 *  Declarations come from `tsc -p tsconfig.build.json` (dts: false), matching
 *  dsh's apps/cli build. */
export default defineConfig({
  entry: { bin: 'lib/types/bin.js', desktop: 'lib/types/desktop.js', 'agent-overlay': 'lib/types/agent-overlay.js' },
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: ['lib/*.js'],
})
