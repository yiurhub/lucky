/** The dsh design tokens, as one stylesheet.
 *
 *  dsh ships them as CSS text build-inlined into the theme package's client
 *  bundle's page resource registry (`ui-theme/src/client/styles.ts` imports
 *  every sheet, which the client build compiles into module resources), so no
 *  stylesheet reaches a path a consumer could link. Both consumers are builds,
 *  not runtime: `apps/web`'s vite pass prepends the text to `dsh-theme.css`,
 *  and the desktop shell's tsdown pass inlines it into the main process, which
 *  injects it into the dsh page it hosts. One reader serves both. */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** dsh's own `styles.ts` import order — base first, so later sheets cascade over it. */
const SHEETS = ['base', 'corner-shape', 'design-platform', 'focus', 'onboarding', 'scrollbar', 'gradient-shadow-text', 'shiki']

/** A shipped sheet this package overrides, because the installed client bundle
 *  lags dsh's source. Inlined rather than read from a file: this package has no
 *  build step, so a sibling asset's path is whatever the importing bundler
 *  happens to rewrite the module to. Drop an entry once the package catches up.
 *
 *  The scrollbar skin is the sole consumer of the four --dsw-alias-scrollbar-*
 *  tokens; without it every scrolling region renders the UA bar, which ignores
 *  the theme. The rules sit on `body`, not `html`: design-platform.css declares
 *  the --dsw-alias-* tokens on `body` and custom properties only inherit
 *  downward, so an `html` rule resolves them to the guaranteed-invalid value. */
const OVERRIDES: Readonly<Record<string, string>> = {
  scrollbar: `body {
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l1);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l1);
  --dsh-scrollbar-thumb-border: 0px;
  --dsh-scrollbar-track-margin: 0px;
  --dsh-scrollbar-width: 8px;
}

/* The two paths are mutually exclusive, and the gate is load-bearing: a
   non-auto scrollbar-width or scrollbar-color makes Chromium and Safari drop
   every ::-webkit-scrollbar* rule for that element, hover pseudo-element
   included, so declaring both unconditionally leaves the hover tokens with no
   rendering at all. selector() is true only where the pseudo-element is
   unimplemented, i.e. Firefox. */
@supports not selector(::-webkit-scrollbar) {
  body,
  body * {
    scrollbar-width: thin;
    scrollbar-color: var(--dsh-scrollbar-thumb) transparent;
  }
}

::-webkit-scrollbar {
  width: var(--dsh-scrollbar-width);
  height: var(--dsh-scrollbar-width);
}

::-webkit-scrollbar-track {
  margin-block: var(--dsh-scrollbar-track-margin);
  background: transparent;
}

::-webkit-scrollbar-thumb {
  border: var(--dsh-scrollbar-thumb-border) solid transparent;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsh-scrollbar-thumb);
  background-clip: content-box;
}

::-webkit-scrollbar-thumb:hover {
  background-color: var(--dsh-scrollbar-thumb-hover);
}

::-webkit-scrollbar-corner {
  background: transparent;
}
`,
}

/** The consolidated sheet and every input it was read from. */
export interface DshTokenSheets {
  readonly css: string
  readonly files: readonly string[]
}

/**
 * Read the dsh design-token sheets out of the installed theme package's client bundle.
 * @returns The stylesheet text plus its source files, for a caller that watches its inputs.
 */
export function dshTokenSheets(): DshTokenSheets {
  const require = createRequire(import.meta.url)
  const bundle = join(dirname(require.resolve('@deepseek-ai/dsh-client-ui-theme/package.json')), 'lib', 'client.js')
  const source = readFileSync(bundle, 'utf8')
  // Build-inlined sheets live in the page resource registry the module loader
  // installs: one `"src/styles/<name>.css": { text: context => `...` }` entry
  // per imported sheet, in import order. No sheet interpolates its context.
  const found = new Map<string, string>()
  for (const match of source.matchAll(/"src\/styles\/([a-z-]+)\.css":\{text:context=>`((?:[^`\\]|\\.)*)`\}/gu)) {
    found.set(match[1], match[2].replace(/\\`/g, '`').replace(/\\\\/g, '\\'))
  }
  if (!found.has('design-platform')) {
    throw new Error('dsh token sheets not found in the @deepseek-ai/dsh-client-ui-theme client bundle')
  }
  // Known sheets first, then any the package grows — a dependency bump must not
  // silently drop one.
  const names = [
    ...SHEETS.filter(name => found.has(name) || name in OVERRIDES),
    ...[...found.keys()].filter(name => !SHEETS.includes(name)),
  ]
  return {
    css: names.map(name => `/* ${name} */\n${OVERRIDES[name] ?? found.get(name)}`).join('\n'),
    files: [bundle],
  }
}
