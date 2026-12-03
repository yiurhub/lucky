/** Bundle the Electron main process and its preloads from the TypeScript program
 *  in `lib/types/` — dsh desktop's shape (`tsc -b` for the program, tsdown for
 *  the artifacts electron actually loads), with one departure that Lucky's own
 *  dependencies force.
 *
 *  dsh externalizes `electron` alone and inlines everything else. Lucky cannot:
 *  the main process uses pino, whose worker is a separate file on disk, and
 *  sherpa-onnx-node, whose binding is a native `.node` — inlining either leaves
 *  the artifact pointing at a file that was never emitted. Those two (plus
 *  pino's pretty transport) are named explicitly, and every other third-party
 *  dependency stays external too: the staged app closure ships them and the
 *  packaging verifies each one is there. What is bundled is the workspace
 *  packages — they are consumed as TypeScript sources, so nothing else can read
 *  them at runtime. */

import { defineConfig, type UserConfig } from 'tsdown'
import { dshTokenSheets } from '@lucky/ui-theme/dsh-tokens.js'

/** Kept out of the bundle because the runtime needs their files beside it:
 *  pino's worker, sherpa's native binding, and the shared art the assets entry
 *  resolves through its own `import.meta.url` (inlined, it would rebase onto
 *  `lib/` and every icon would read as missing). */
const RUNTIME_ASSET_DEPENDENCIES = ['pino', 'sherpa-onnx-node', '@lucky/assets']

/** Virtual-id suffix. tsdown's own css guard matches ids ENDING in `.css`, so
 *  the virtual id must not — otherwise the guard claims the module and asks for
 *  a CSS pipeline this build deliberately does not have. */
const RAW_SUFFIX = '.mjs'

/** `import text from 'virtual:dsh-tokens.css?raw'` — a vite import this build
 *  has to answer too, since the dsh token sheet is inlined into the main process
 *  and injected into the dsh page it hosts. The sheet has no source file (dsh
 *  inlines it into the theme package's client bundle), so the specifier is
 *  virtual and the text comes from the same reader `apps/web`'s vite pass uses. */
const VIRTUAL_TOKEN_SHEET = 'virtual:dsh-tokens.css'
const cssRaw = {
  name: 'lucky-css-raw',
  resolveId(source: string) {
    if (source === `${VIRTUAL_TOKEN_SHEET}?raw`) return `\0raw:${VIRTUAL_TOKEN_SHEET}${RAW_SUFFIX}`
    return null
  },
  load(id: string) {
    if (id !== `\0raw:${VIRTUAL_TOKEN_SHEET}${RAW_SUFFIX}`) return null
    return { code: `export default ${JSON.stringify(dshTokenSheets().css)}`, moduleSideEffects: false }
  },
}

const node: Partial<UserConfig> = {
  outDir: 'lib',
  platform: 'node',
  target: 'es2022',
  fixedExtension: false,
  dts: false,
  clean: false,
  sourcemap: true,
  plugins: [cssRaw],
  deps: {
    neverBundle: ['electron', ...RUNTIME_ASSET_DEPENDENCIES],
    // tsdown externalizes `package.json` dependencies by default (its node
    // platform rule) — the right rule here: a third-party dependency is staged
    // beside the app and verified present, so bundling it would only duplicate
    // it. The workspace packages are the exception and the only exception —
    // they are consumed as TypeScript sources through their `exports` map, so
    // they have to be inlined. An empty `onlyBundle` asserts the same thing
    // about every node_modules dependency: one that ever reaches the bundle
    // fails the build instead of quietly shipping a second copy.
    alwaysBundle: [/^@lucky\//],
    onlyBundle: [],
  },
}

export default defineConfig([
  {
    ...node,
    entry: ['lib/types/main.js'],
    format: ['esm'],
  },
  {
    ...node,
    // Sandboxed Electron preloads run as CommonJS even though the application
    // package is ESM; `entryFileNames` pins the name the main process loads.
    entry: { preload: 'lib/types/preload.js' },
    format: ['cjs'],
    outputOptions: { entryFileNames: 'preload.cjs' },
  },
])
