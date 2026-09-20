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

import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { defineConfig, type UserConfig } from 'tsdown'
import { dshTokenSheets } from './scripts/dsh-token-sheets.mjs'

const APP_ROOT = import.meta.dirname

/** Kept out of the bundle because the runtime needs their files beside it. */
const RUNTIME_ASSET_DEPENDENCIES = ['pino', 'pino-pretty', 'sherpa-onnx-node']

/** Virtual-id suffix. tsdown's own css guard matches ids ENDING in `.css`, so
 *  the virtual id must not — otherwise the guard claims the module and asks for
 *  a CSS pipeline this build deliberately does not have. */
const RAW_SUFFIX = '.mjs'

/** `import text from './x.css?raw'` — a vite import this build has to answer
 *  too, since the dsh token sheet is read at runtime and inlined into the dsh
 *  page. The sheet has no source file (dsh inlines it into the theme package's
 *  client bundle), so its specifier is virtual and the text comes from the same
 *  reader the renderer build uses. A real file is resolved against the importer
 *  first; a miss falls back to the app root, because the emitted program lives
 *  one level down (`lib/types/`) while the specifier keeps its source spelling
 *  (`../renderer/...`). */
const VIRTUAL_TOKEN_SHEET = 'virtual:dsh-tokens.css'
const cssRaw = {
  name: 'lucky-css-raw',
  resolveId(source: string, importer: string | undefined) {
    if (!source.endsWith('?raw')) return null
    const path = source.slice(0, -'?raw'.length)
    if (path === VIRTUAL_TOKEN_SHEET) return `\0raw:${VIRTUAL_TOKEN_SHEET}${RAW_SUFFIX}`
    if (isAbsolute(path)) return `\0raw:${path}${RAW_SUFFIX}`
    const from = importer === undefined ? APP_ROOT : resolve(importer, '..')
    const relative = resolve(from, path)
    if (existsSync(relative)) return `\0raw:${relative}${RAW_SUFFIX}`
    // The emitted program sits one level deeper than the source, so a
    // `../renderer/...` specifier lands beside `lib/` instead of inside the app.
    // Retrying with the leading parents dropped maps it back onto the app root.
    return `\0raw:${resolve(APP_ROOT, path.replace(/^(?:\.\.?\/)+/, ''))}${RAW_SUFFIX}`
  },
  load(id: string) {
    if (!id.startsWith('\0raw:')) return null
    const file = id.slice('\0raw:'.length, -RAW_SUFFIX.length)
    if (file === VIRTUAL_TOKEN_SHEET) {
      return { code: `export default ${JSON.stringify(dshTokenSheets().css)}`, moduleSideEffects: false }
    }
    const text = readFileSync(file, 'utf-8')
    return { code: `export default ${JSON.stringify(text)}`, moduleSideEffects: false }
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
