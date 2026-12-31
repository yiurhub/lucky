import { defineConfig } from 'tsdown'

/** The lucky CLI ships its command. Declarations come from
 *  `tsc -p tsconfig.build.json` (dts: false), matching dsh's apps/cli build. */
export default defineConfig({
  entry: { bin: 'lib/types/bin.js', desktop: 'lib/types/desktop.js' },
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: ['lib/*.js'],
})
