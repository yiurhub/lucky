/** The web application's own vite build (pet, console, agents, ask, approval,
 *  bubbles, flyout). It is a browser app with its own chunking needs, so it is
 *  configured and built on its own — the desktop shell (main + preloads) builds
 *  separately with `tsc` + `tsdown`, the way dsh's two trees do. */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { tokenSheets } from '@lucky/ui-theme/dsh-tokens.js'

/** Standalone vite serve is not lucky's dev loop: every window loads the
 *  built tree the backend (or the desktop shell's scheme) serves, and a bare
 *  vite server has no `/api`. dsh rejects the same command in its apps/web. */
function rejectStandaloneServe(): Plugin {
  return {
    name: 'lucky:reject-standalone-web-serve',
    config(_config, env) {
      if (env.command === 'serve') {
        throw new Error(
          'apps/web is not a standalone application: windows load the built tree served by the backend. '
          + 'Run `pnpm dev:web` to watch-build the app and libs beside the host, or `pnpm web` to build and serve.',
        )
      }
    },
  }
}

/** dsh ships its design tokens as strings build-inlined into the theme
 *  package's client bundle, not as stylesheets (`@lucky/ui-theme/dsh-tokens`).
 *  Lucky's windows are plain HTML, so the sheets are prepended to the file that
 *  maps them onto Lucky's token names — dsh's own bundler does the same job at
 *  build time for the dsh web shell. */
function dshTokenSheetPlugin(): Plugin {
  return {
    name: 'lucky:dsh-token-sheets',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replace(/\\/gu, '/').endsWith('/ui-theme/src/dsh-theme.css')) return null
      const { css, files } = tokenSheets()
      for (const file of files) this.addWatchFile(file)
      return { code: `${css}\n${code}`, map: null }
    },
  }
}

/** The built-in browser plugins are the workspace client packages that declare
 *  `lucky.client`. This reads the package manifests (dsh's client-modules
 *  scanner does the same at runtime) and emits one import per package; the
 *  app never keeps a hand-written plugin roster. */
function clientPlugins(): Plugin {
  const virtualId = 'virtual:lucky-client-plugins'
  const resolved = `\0${virtualId}`
  const repo = resolve(import.meta.dirname, '../..')
  let builtinRows: Array<{ id: string; version?: string; description?: string }> = []
  /** dsh's detail document format: README markdown without BOM or front matter, capped like the backend reader. */
  const detailSlug = (name: string): string => name.replace(/^@/u, '').replace(/\//gu, '-')
  const readReadme = (dir: string, file: string): { path: string; markdown: string } | null => {
    const path = join(dir, file)
    if (!existsSync(path)) return null
    const markdown = readFileSync(path, 'utf8').replace(/^\uFEFF/u, '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, '').slice(0, 64 * 1024)
    return { path, markdown }
  }
  return {
    name: 'lucky:client-plugins',
    resolveId(id) {
      return id === virtualId ? resolved : null
    },
    load(id) {
      if (id !== resolved) return null
      const root = join(repo, 'packages/client')
      const entries: string[] = []
      const info: string[] = []
      const shellWindows = new Set<string>()
      builtinRows = []
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const manifestPath = join(root, entry.name, 'package.json')
        if (!existsSync(manifestPath)) continue
        this.addWatchFile(manifestPath)
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
          name?: unknown
          version?: unknown
          description?: unknown
          lucky?: { client?: { platform?: unknown; windows?: unknown; shellWindows?: unknown } }
        }
        if (typeof manifest.name !== 'string' || manifest.lucky?.client?.platform !== 'web') continue
        const windows = Array.isArray(manifest.lucky?.client?.windows)
          ? manifest.lucky.client.windows.filter((w): w is string => typeof w === 'string')
          : ['*']
        const declaredShellWindows = Array.isArray(manifest.lucky?.client?.shellWindows)
          ? manifest.lucky.client.shellWindows.filter((w): w is string => typeof w === 'string')
          : []
        for (const shellWindow of declaredShellWindows) {
          if (!windows.includes('*') && !windows.includes(shellWindow)) {
            throw new Error(`${manifest.name}: shellWindows entry ${JSON.stringify(shellWindow)} is not declared in lucky.client.windows`)
          }
          shellWindows.add(shellWindow)
        }
        entries.push(`  { id: ${JSON.stringify(manifest.name)}, windows: ${JSON.stringify(windows)}, load: () => import('${manifest.name}/client') }`)
        const packageDir = join(root, entry.name)
        const detail: Record<string, string> = {}
        for (const [language, file] of [['en', 'README.md'], ['zh', 'README.zh.md']] as const) {
          const readme = readReadme(packageDir, file)
          if (readme === null) continue
          this.addWatchFile(readme.path)
          detail[language] = readme.markdown
        }
        if (Object.keys(detail).length > 0) {
          this.emitFile({
            type: 'asset',
            fileName: `client-plugin-details/${detailSlug(manifest.name)}.json`,
            source: JSON.stringify(detail),
          })
        }
        const version = typeof manifest.version === 'string' ? `, version: ${JSON.stringify(manifest.version)}` : ''
        const description = typeof manifest.description === 'string'
          ? `, description: ${JSON.stringify(manifest.description)}`
          : ''
        info.push(`  { id: ${JSON.stringify(manifest.name)}${version}${description} }`)
        builtinRows.push({
          id: manifest.name,
          ...(typeof manifest.version === 'string' ? { version: manifest.version } : {}),
          ...(typeof manifest.description === 'string' ? { description: manifest.description } : {}),
        })
      }
      this.emitFile({
        type: 'asset',
        fileName: 'builtin-plugins.json',
        source: JSON.stringify([...builtinRows].sort((a, b) => a.id.localeCompare(b.id))),
      })
      return `export const BUILTIN_PLUGINS = [\n${entries.sort().join(',\n')}\n]\n`
        + `export const BUILTIN_PLUGIN_INFO = [\n${info.sort().join(',\n')}\n]\n`
        + `export const SHELL_WINDOWS = ${JSON.stringify([...shellWindows].sort())}\n`
    },
  }
}

/** Match a node_modules module id against `/`-separated path fragments —
 *  Rolldown passes forward-slash ids, but normalize for Windows callers. */
function chunkTest(...fragments: string[]): (id: string) => boolean {
  return id => {
    if (!id.includes('node_modules')) return false
    const path = id.replace(/\\/gu, '/')
    return fragments.some(fragment => path.includes(fragment))
  }
}

/** The console's idle vendor warmup dynamic-imports the recharts root barrel,
 *  which forces every chart type into the bundle even though the usage panel
 *  uses only its area/bar charts. Redirect that one warmup specifier to a
 *  narrow re-export so the unused chart families tree-shake out. */
function rechartsWarmupSubset(): Plugin {
  const virtualId = 'virtual:lucky-recharts-subset'
  const resolved = `\0${virtualId}`
  return {
    name: 'lucky:recharts-warmup-subset',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source !== 'recharts' || importer === undefined) return null
      if (!importer.replace(/\\/gu, '/').endsWith('/ui-settings/src/prefetch-vendors.ts')) return null
      return resolved
    },
    load(id) {
      if (id !== resolved) return null
      return 'export { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"\n'
    },
  }
}

/** Vite emits CSS-referenced font files while transforming a stylesheet even
 *  when tree-shaking later drops the stylesheet chunk (dsh's KaTeX CSS dies
 *  with the unused markdown export). Drop emitted font assets no surviving
 *  chunk or stylesheet references. */
function pruneOrphanFonts(): Plugin {
  return {
    name: 'lucky:prune-orphan-fonts',
    generateBundle(_, bundle) {
      const texts: string[] = []
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk') texts.push(item.code)
        else if (typeof item.source === 'string') texts.push(item.source)
      }
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type !== 'asset' || !/\.(woff2?|ttf|otf|eot)$/u.test(fileName)) continue
        const base = fileName.split('/').pop()!
        if (!texts.some(text => text.includes(base))) delete bundle[fileName]
      }
    },
  }
}

/** dsh's primitives barrel re-exports markdown/KaTeX/shiki components that
 *  carry side-effect CSS imports; Rolldown keeps every side-effectful
 *  re-export even when nothing imports the binding. Marking the package's TS
 *  modules side-effect-free lets unused exports (and their heavy trees)
 *  tree-shake away while used components keep their CSS imports. */
function dshPrimitivesSideEffects(): Plugin {
  const pkg = '/@deepseek-ai/dsh-client-ui-primitives/src/client/'
  return {
    name: 'lucky:dsh-primitives-side-effects',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (resolved === null || resolved.external) return resolved
      const id = resolved.id.replace(/\\/gu, '/')
      if (!id.includes(pkg)) return resolved
      // The package's own modules and the barrel itself must be side-effect
      // free regardless of who imports them — an external consumer importing
      // one icon from `/client` otherwise retains every re-export in the
      // barrel (Markdown, KaTeX, shiki, the plugin-manager panel).
      if (!/\.(ts|tsx)$/u.test(id) && !id.endsWith('/index.ts')) return resolved
      return { ...resolved, moduleSideEffects: false }
    },
  }
}

export default defineConfig(({ mode }) => ({
  root: import.meta.dirname,
  base: './',
  appType: 'mpa',
  plugins: [rejectStandaloneServe(), dshTokenSheetPlugin(), dshPrimitivesSideEffects(), rechartsWarmupSubset(), pruneOrphanFonts(), clientPlugins(), react()],
  resolve: {
    alias: [
      // Every syntax-highlight consumer (diff viewer, console vendor warmup)
      // gets highlight.js's common-language build instead of the full bundle.
      { find: /^highlight\.js$/u, replacement: 'highlight.js/lib/common' },
      { find: '@web', replacement: resolve(import.meta.dirname, 'src') },
      { find: '@deepseek-ai/dsh-client-ui-primitives/client', replacement: join(import.meta.dirname, '../../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts') },
      // dsh's plugin-manager page source imports the pure slot core's resolveSlotLabel.
      { find: '@deepseek-ai/dsh-client-ui-slots/client', replacement: join(import.meta.dirname, '../../node_modules/@deepseek-ai/dsh-client-ui-slots/src/client/index.ts') },
      { find: '@deepseek-ai/dsh-client-connection/client', replacement: join(import.meta.dirname, '../../node_modules/@deepseek-ai/dsh-client-connection/src/client/index.ts') },
      { find: '@deepseek-ai/dsh-typert-registry/client', replacement: join(import.meta.dirname, '../../node_modules/@deepseek-ai/dsh-typert-registry/src/client/index.ts') },
      { find: '@deepseek-ai/dsh-api-gateway/client', replacement: join(import.meta.dirname, '../../node_modules/@deepseek-ai/dsh-api-gateway/src/client/index.ts') },
    ],
    // Single physical copy. react/react-dom so each entry shares one copy;
    // @codemirror/* so a custom HighlightStyle registers on the facet the
    // editor actually reads.
    dedupe: ['react', 'react-dom', '@codemirror/state', '@codemirror/view', '@codemirror/language'],
  },
  // css-modules export both dashed and camel keys — settings panel
  // class lists map by their original dashed names (see ui/settings/scoped.ts).
  css: {
    modules: { localsConvention: 'camelCase' },
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(mode),
    'process.env.LUCKY_MULTI_INSTANCE': JSON.stringify(process.env.LUCKY_MULTI_INSTANCE ?? ''),
    // NodePlatformServices fallback path — inert defaults so the no-bridge
    // branch never ReferenceErrors in the browser.
    'process.env.DATA_DIR': JSON.stringify(process.env.DATA_DIR ?? ''),
    'process.env.LOGS_DIR': JSON.stringify(process.env.LOGS_DIR ?? ''),
    'process.env.IS_PACKAGED': JSON.stringify(process.env.IS_PACKAGED ?? ''),
  },
  build: {
    // Beside the app's own sources; the backend serves this tree as the web
    // document and the desktop shell serves the same tree over `lucky-app://`.
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    // modulePreload off: the shared index.html entry otherwise modulepreloads
    // EVERY chunk reachable through its dynamic imports — including
    // vendor-editor (2.6 MB CodeMirror) and vendor-highlight — so the pet
    // window downloaded + parsed heavy editors it never uses. Each window now
    // loads only the chunks it actually imports; panels fetch their vendors on
    // open (covered by the panel skeleton).
    modulePreload: false,
    cssCodeSplit: true,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      // index.html is the pet + settings + agents shared entry; ask.html,
      // approval.html and tray.html are dedicated lightweight entries so those
      // popups skip the shared chunk and open instantly.
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        ask: resolve(import.meta.dirname, 'ask.html'),
        approval: resolve(import.meta.dirname, 'approval.html'),
        tray: resolve(import.meta.dirname, 'tray.html'),
      },
      output: {
        // Non-recursive groups can form circular chunks; Rolldown's remedy is
        // strict module execution order (Vite already sets entry signatures
        // off for app builds).
        strictExecutionOrder: true,
        // Vendor split. Rolldown's legacy manualChunks callback captured a
        // group's dependencies recursively, so the chart group owned React and
        // every window statically loaded echarts/recharts at boot. Explicit
        // groups with a priority and no recursive capture keep each vendor in
        // its own chunk; a window loads only what its own graph imports.
        advancedChunks: {
          groups: [
            // The CJS interop helper must stay out of every vendor chunk: a
            // chunk importing it from vendor-pixi would execute the whole pixi
            // chunk in every window (Cubism 2 runtime crash, blank UI).
            { name: 'vendor-cjs', test: (id: string) => id.endsWith('commonjsHelpers.js'), priority: 1000, includeDependenciesRecursively: false },
            { name: 'vendor-react', test: chunkTest('/react-dom/', '/react/'), priority: 100, includeDependenciesRecursively: false },
            // Cordis is the window kernel's runtime, so it boots with every
            // window; dsh's client UI is not, and stays out of the boot graph.
            { name: 'vendor-cordis', test: chunkTest('/@deepseek-ai/cordis/', '/@deepseek-ai/cordis-plugin-', '/@deepseek-ai/cosmokit/'), priority: 95, includeDependenciesRecursively: false },
            // No catch-all @deepseek-ai/dsh-util-* group either: it lumped the
            // tiny crypto util used by every store with text-search (fuzzysort)
            // and other node-side utils, whose deps got merged into the console
            // plugin-manager chunk — booting randomUUID pulled that whole tree.
            // The icon-artwork data table boots with every window (the icon
            // sprite mounts before first render); keeping it out of the dsh
            // component chunk keeps that boot load to the glyph table alone.
            { name: 'vendor-dsh-icons', test: chunkTest('/@deepseek-ai/dsh-client-ui-primitives/src/client/icons/artwork'), priority: 91, includeDependenciesRecursively: false },
            // No catch-all @deepseek-ai group: it forced every dsh module used
            // anywhere in the app (the locale dictionaries every window's i18n
            // loads, the menu atoms the tray loads, and the markdown/KaTeX/
            // plugin-panel trees only the console pages load) into one ~430 KB
            // chunk, so opening the tray or pet dragged the whole graph in.
            // Left to the import graph, each window loads only what it reaches.
            { name: 'vendor-editor', test: chunkTest('/codemirror/', '/@codemirror/', '/@uiw/react-codemirror/', '/@lezer/'), priority: 70, includeDependenciesRecursively: false },
            { name: 'vendor-highlight', test: chunkTest('/highlight.js/', '/shiki/', '/refractor/'), priority: 70, includeDependenciesRecursively: false },
            { name: 'vendor-charts', test: chunkTest('/echarts/', '/zrender/', '/recharts/'), priority: 70, includeDependenciesRecursively: false },
            // No shared markdown group: the pet bubble renders through dsh's
            // MarkdownText like the console pages, so the markdown/KaTeX tree
            // is shared by the import graph instead of a forced vendor group.
            // Live2D — pet only; isolated so non-pet windows never load it.
            { name: 'vendor-pixi', test: chunkTest('/pixi.js/', '/pixi-live2d-display/', '/@pixi/'), priority: 60, includeDependenciesRecursively: false },
            { name: 'vendor-katex', test: chunkTest('/katex/'), priority: 50, includeDependenciesRecursively: false },
            { name: 'vendor-diff', test: chunkTest('/diff2html/'), priority: 40, includeDependenciesRecursively: false },
          ],
        },
      },
    },
  },
}))
