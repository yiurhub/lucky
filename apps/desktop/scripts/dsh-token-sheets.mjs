/** The dsh design tokens, as one stylesheet.
 *
 *  dsh ships them as strings build-inlined into the theme package's client
 *  bundle (`ui-theme/src/client/styles.ts` imports every sheet with `?inline`),
 *  so no stylesheet ever reaches disk and the published package carries none.
 *  Both halves of the desktop build need the text — the renderer prepends it to
 *  `dsh-theme.css`, the main process injects it into the dsh page — so one
 *  reader serves both. A sheet whose installed bundle revision lags dsh's
 *  source is overridden from `scripts/dsh-sheets/`, which is deleted once the
 *  package catches up. */

import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)

/** dsh's own `styles.ts` order — base first, so later sheets cascade over it. */
const SHEETS = ['base', 'corner_shape', 'design_platform', 'scrollbar', 'gradient_shadow_text', 'shiki']
const OVERRIDE_DIR = resolve(import.meta.dirname, 'dsh-sheets')

/**
 * Consolidate the token sheets.
 * @returns The stylesheet text plus every file it was read from, for a caller that watches its inputs.
 */
export function dshTokenSheets() {
  const bundle = join(dirname(require.resolve('@deepseek-ai/dsh-client-ui-theme/package.json')), 'lib', 'client.js')
  const source = readFileSync(bundle, 'utf8')
  const found = new Map()
  for (const match of source.matchAll(/([A-Za-z_$][A-Za-z0-9_$]*)_css_default = ("(?:[^"\\]|\\.)*")/gu)) {
    if (!found.has(match[1])) found.set(match[1], JSON.parse(match[2]))
  }
  if (!found.has('design_platform')) {
    throw new Error('dsh token sheets not found in the @deepseek-ai/dsh-client-ui-theme client bundle')
  }
  const overrides = new Map(
    readdirSync(OVERRIDE_DIR).map(file => [basename(file, '.css'), readFileSync(join(OVERRIDE_DIR, file), 'utf8')]),
  )
  // Known sheets first, then any the package grows — a dependency bump must not
  // silently drop one.
  const names = [
    ...SHEETS.filter(name => found.has(name) || overrides.has(name)),
    ...[...found.keys()].filter(name => !SHEETS.includes(name)),
  ]
  return {
    css: names.map(name => `/* ${name} */\n${overrides.get(name) ?? found.get(name)}`).join('\n'),
    files: [bundle, ...[...overrides.keys()].map(name => join(OVERRIDE_DIR, `${name}.css`))],
  }
}
