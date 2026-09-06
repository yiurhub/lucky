import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => ({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@main': resolve(__dirname, 'src/main'),
        '@shared': resolve(__dirname, 'src/shared'),
      },
    },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
      },
    },
  },
  renderer: {
    // Mirrors upstream's renderer build (packages/desktop/electron.vite.config.ts):
    // MPA with one HTML entry per window + manualChunks that splits heavy
    // vendor libs into their own chunks, so a lightweight window (ask/approval)
    // never pulls CodeMirror / highlight / Shiki / diff2html / pixi / echarts
    // it does not use.
    root: resolve(__dirname, 'renderer'),
    base: './',
    appType: 'mpa',
    plugins: [react()],
    // css-modules export both dashed and camel keys — settings panel
    // class lists map by their original dashed names (see ui/settings/scoped.ts).
    css: {
      modules: { localsConvention: 'camelCase' },
    },
    // INTEGRATION: define process.env for renderer.
    // Constants.ts and appEnv.ts read process.env.NODE_ENV and LUCKY_MULTI_INSTANCE.
    define: {
      'process.env.NODE_ENV': JSON.stringify(mode),
      'process.env.LUCKY_MULTI_INSTANCE': JSON.stringify(process.env.LUCKY_MULTI_INSTANCE ?? ''),
      // NodePlatformServices fallback path (common/platform/index.ts) — inert
      // defaults so the no-bridge branch never ReferenceErrors in the browser.
      'process.env.DATA_DIR': JSON.stringify(process.env.DATA_DIR ?? ''),
      'process.env.LOGS_DIR': JSON.stringify(process.env.LOGS_DIR ?? ''),
      'process.env.IS_PACKAGED': JSON.stringify(process.env.IS_PACKAGED ?? ''),
    },
    resolve: {
      alias: {
        '@renderer': resolve(__dirname, 'renderer'),
        '@shared': resolve(__dirname, 'src/shared'),
      },
      // Single physical copy (mirrors upstream). react/react-dom so each entry
      // shares one copy; @codemirror/* so a custom HighlightStyle registers on
      // the facet the editor actually reads.
      dedupe: ['react', 'react-dom', '@codemirror/state', '@codemirror/view', '@codemirror/language'],
    },
    build: {
      target: 'es2022',
      // modulePreload off: the shared index.html entry otherwise modulepreloads
      // EVERY chunk reachable through its dynamic imports — including
      // vendor-editor (2.6 MB CodeMirror) and vendor-highlight — so the pet
      // window downloaded + parsed heavy editors it never uses. Each window
      // now loads only the chunks it actually imports; panels fetch their
      // vendors on open (covered by the panel skeleton).
      modulePreload: false,
      cssCodeSplit: true,
      chunkSizeWarningLimit: 1500,
      rollupOptions: {
        // index.html is the pet + settings + agents shared entry; ask.html
        // and approval.html are dedicated lightweight entries so those
        // popups skip the shared chunk and open instantly.
        input: {
          index: resolve(__dirname, 'renderer/index.html'),
          ask: resolve(__dirname, 'renderer/ask.html'),
          approval: resolve(__dirname, 'renderer/approval.html'),
        },
        output: {
          // Vendor split copied 1:1 from upstream; lucky-specific libs (pixi,
          // echarts/recharts, markdown-it, shiki, react-json-view) slotted
          // into the same pattern. A window only loads the vendors it imports.
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/react-dom/') || id.includes('/react/')) return 'vendor-react';
            // dsh client packages — the console window's component/token
            // source. Isolated so ask/approval entries that don't import
            // them never pay for the bundle.
            if (id.includes('/@deepseek-ai/')) return 'vendor-dsh';
            if (
              id.includes('/react-markdown/') ||
              id.includes('/remark-') ||
              id.includes('/rehype-') ||
              id.includes('/unified/') ||
              id.includes('/mdast-') ||
              id.includes('/hast-') ||
              id.includes('/micromark') ||
              id.includes('/markdown-it/')
            ) {
              return 'vendor-markdown';
            }
            if (id.includes('/highlight.js/') || id.includes('/shiki/') || id.includes('/refractor/')) {
              return 'vendor-highlight';
            }
            if (
              id.includes('/codemirror/') ||
              id.includes('/@codemirror/') ||
              id.includes('/@uiw/react-codemirror/') ||
              id.includes('/@lezer/')
            ) {
              return 'vendor-editor';
            }
            if (id.includes('/katex/')) return 'vendor-katex';
            if (id.includes('/@icon-park/')) return 'vendor-icons';
            if (id.includes('/diff2html/')) return 'vendor-diff';
            // Live2D — pet only; isolated so non-pet windows never load it.
            if (id.includes('/pixi.js/') || id.includes('/pixi-live2d-display/') || id.includes('/@pixi/')) {
              return 'vendor-pixi';
            }
            // Rollup's CJS interop helper file must NOT land inside vendor-pixi:
            // any chunk importing it from there would execute the whole pixi
            // chunk in every window (Cubism 2 runtime crash, blank UI). Match
            // ONLY the helper file — CJS proxy modules carry '?commonjs-'
            // queries and MUST stay with their importers.
            if (id.endsWith('commonjsHelpers.js')) return 'vendor-cjs';
            if (id.includes('/echarts/') || id.includes('/zrender/') || id.includes('/recharts/')) {
              return 'vendor-charts';
            }
            if (id.includes('/@uiw/react-json-view/')) return 'vendor-json';
            return undefined;
          },
        },
      },
    },
  },
}));
