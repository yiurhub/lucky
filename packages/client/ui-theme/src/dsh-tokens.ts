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

/** Lucky's global style-token map — the readable source of the token contract.
 *
 *  Left: the token every Lucky window and plugin consumes (`--lucky-*`).
 *  Right: the default dsh implementation's token (`--dsw-*` / `--ds-*`), filled
 *  by the design sheet compiled ahead of `dsh-theme.css`.
 *
 *  Add a row here when a component starts using a new token. A registered
 *  `ThemeTokenProvider` replaces the left column's values for the same names;
 *  the dsh sheet stays the default implementation, so existing windows and
 *  community dsh themes keep working unchanged.
 */
export interface LuckyTokenRow {
  token: `--lucky-${string}`
  dsh: `--dsw-${string}` | `--ds-${string}`
  /** Lucky-owned default when the token pins the dsh side instead of aliasing
   *  it; the alias sheet writes the lucky value and feeds the dsh token from it. */
  value?: string
}

export const LUCKY_TOKEN_MAP: readonly LuckyTokenRow[] = [
  // ── Surfaces ────────────────────────────────────────────────────
  { token: '--lucky-alias-bg-base', dsh: '--dsw-alias-bg-base' },
  { token: '--lucky-alias-bg-layer-1', dsh: '--dsw-alias-bg-layer-1' },
  { token: '--lucky-alias-bg-layer-2', dsh: '--dsw-alias-bg-layer-2' },
  { token: '--lucky-alias-bg-layer-3', dsh: '--dsw-alias-bg-layer-3' },
  { token: '--lucky-alias-bg-mask-1', dsh: '--dsw-alias-bg-mask-1' },
  { token: '--lucky-alias-bg-mask-2', dsh: '--dsw-alias-bg-mask-2' },
  { token: '--lucky-alias-bg-module-platform', dsh: '--dsw-alias-bg-module-platform' },
  { token: '--lucky-alias-bg-overlay', dsh: '--dsw-alias-bg-overlay' },
  { token: '--lucky-alias-bg-skeleton', dsh: '--dsw-alias-bg-skeleton' },
  { token: '--lucky-menu-surface-fill', dsh: '--dsw-menu-surface-fill' },
  { token: '--lucky-mask-blur', dsh: '--dsw-mask-blur' },

  // ── Labels, links, markdown ─────────────────────────────────────
  { token: '--lucky-alias-label-caption', dsh: '--dsw-alias-label-caption' },
  { token: '--lucky-alias-label-dimmed', dsh: '--dsw-alias-label-dimmed' },
  { token: '--lucky-alias-label-primary', dsh: '--dsw-alias-label-primary' },
  { token: '--lucky-alias-label-primary-foreground', dsh: '--dsw-alias-label-primary-foreground' },
  { token: '--lucky-alias-label-secondary', dsh: '--dsw-alias-label-secondary' },
  { token: '--lucky-alias-label-tertiary', dsh: '--dsw-alias-label-tertiary' },
  { token: '--lucky-alias-link', dsh: '--dsw-alias-link' },
  { token: '--lucky-alias-markdown-code-block', dsh: '--dsw-alias-markdown-code-block' },
  { token: '--lucky-alias-markdown-inline-code', dsh: '--dsw-alias-markdown-inline-code' },
  { token: '--lucky-alias-menu-icon', dsh: '--dsw-alias-menu-icon' },

  // ── Borders ─────────────────────────────────────────────────────
  { token: '--lucky-alias-border-inverted', dsh: '--dsw-alias-border-inverted' },
  { token: '--lucky-alias-border-l1', dsh: '--dsw-alias-border-l1' },
  { token: '--lucky-alias-border-l2', dsh: '--dsw-alias-border-l2' },
  { token: '--lucky-alias-border-l3', dsh: '--dsw-alias-border-l3' },
  { token: '--lucky-alias-border-l4', dsh: '--dsw-alias-border-l4' },

  // ── States ──────────────────────────────────────────────────────
  { token: '--lucky-alias-state-business-primary', dsh: '--dsw-alias-state-business-primary' },
  { token: '--lucky-alias-state-business-tertiary', dsh: '--dsw-alias-state-business-tertiary' },
  { token: '--lucky-alias-state-error-primary', dsh: '--dsw-alias-state-error-primary' },
  { token: '--lucky-alias-state-error-secondary', dsh: '--dsw-alias-state-error-secondary' },
  { token: '--lucky-alias-state-success-primary', dsh: '--dsw-alias-state-success-primary' },
  { token: '--lucky-alias-state-success-tertiary', dsh: '--dsw-alias-state-success-tertiary' },
  { token: '--lucky-alias-state-warn-label', dsh: '--dsw-alias-state-warn-label' },
  { token: '--lucky-alias-state-warn-primary', dsh: '--dsw-alias-state-warn-primary' },
  { token: '--lucky-alias-state-warn-tertiary', dsh: '--dsw-alias-state-warn-tertiary' },

  // ── Brand, buttons, interaction ─────────────────────────────────
  { token: '--lucky-alias-brand-primary', dsh: '--dsw-alias-brand-primary' },
  {
    token: '--lucky-alias-brand-primary-new-colorprimary-new-color',
    dsh: '--dsw-alias-brand-primary-new-colorprimary-new-color',
  },
  { token: '--lucky-alias-button-elevated-fill', dsh: '--dsw-alias-button-elevated-fill' },
  { token: '--lucky-alias-button-info-fill', dsh: '--dsw-alias-button-info-fill' },
  { token: '--lucky-alias-button-primary-dimmed', dsh: '--dsw-alias-button-primary-dimmed' },
  { token: '--lucky-alias-button-primary-fill', dsh: '--dsw-alias-button-primary-fill' },
  { token: '--lucky-alias-button-primary-hover', dsh: '--dsw-alias-button-primary-hover' },
  { token: '--lucky-alias-interactive-bg-active', dsh: '--dsw-alias-interactive-bg-active' },
  { token: '--lucky-alias-interactive-bg-hover', dsh: '--dsw-alias-interactive-bg-hover' },
  { token: '--lucky-alias-interactive-bg-hover-danger', dsh: '--dsw-alias-interactive-bg-hover-danger' },
  { token: '--lucky-alias-interactive-bg-hover-solid', dsh: '--dsw-alias-interactive-bg-hover-solid' },

  // ── Tooltip ─────────────────────────────────────────────────────
  // dsh's tooltip is a dark neutral in both palettes; lucky pins it to the
  // active theme's surface/label tokens so the shared Tooltip primitive follows
  // light/dark and custom lucky token layers.
  {
    token: '--lucky-alias-tooltip-bg',
    dsh: '--dsw-alias-tooltip-bg',
    value: 'var(--lucky-alias-bg-layer-2)',
  },
  {
    token: '--lucky-alias-tooltip-label',
    dsh: '--dsw-alias-tooltip-label',
    value: 'var(--lucky-alias-label-primary)',
  },
  {
    token: '--lucky-alias-tooltip-key-bg',
    dsh: '--dsw-alias-tooltip-key-bg',
    value: 'var(--lucky-alias-bg-layer-3)',
  },

  // ── Scrollbar ───────────────────────────────────────────────────
  { token: '--lucky-alias-scrollbar-bg-l2', dsh: '--dsw-alias-scrollbar-bg-l2' },
  { token: '--lucky-alias-scrollbar-hover-l2', dsh: '--dsw-alias-scrollbar-hover-l2' },

  // ── Typography ──────────────────────────────────────────────────
  { token: '--lucky-font-family', dsh: '--dsw-font-family' },
  { token: '--lucky-font-family-code', dsh: '--ds-font-family-code' },
  { token: '--lucky-font-l-20', dsh: '--dsw-font-l-20' },
  { token: '--lucky-font-s-strong-14', dsh: '--dsw-font-s-strong-14' },
  { token: '--lucky-font-xs-13', dsh: '--dsw-font-xs-13' },
  { token: '--lucky-font-xxxs-11', dsh: '--dsw-font-xxxs-11' },

  // ── Motion ──────────────────────────────────────────────────────
  { token: '--lucky-ease-in-out', dsh: '--ds-ease-in-out' },
  { token: '--lucky-transition-duration', dsh: '--ds-transition-duration' },
  { token: '--lucky-transition-duration-fast', dsh: '--ds-transition-duration-fast' },
  { token: '--lucky-transition-duration-slow', dsh: '--ds-transition-duration-slow' },

  // ── Radii, shadows, elevation ───────────────────────────────────
  { token: '--lucky-radius-lg', dsh: '--dsw-radius-lg' },
  { token: '--lucky-radius-md', dsh: '--dsw-radius-md' },
  { token: '--lucky-radius-sm', dsh: '--dsw-radius-sm' },
  { token: '--lucky-radius-xs', dsh: '--dsw-radius-xs' },
  { token: '--lucky-shadow-lv1', dsh: '--dsw-shadow-lv1' },
  { token: '--lucky-shadow-lv2', dsh: '--dsw-shadow-lv2' },
  { token: '--lucky-elevation-panel', dsh: '--dsw-elevation-panel' },
  { token: '--lucky-elevation-prominent', dsh: '--dsw-elevation-prominent' },
  { token: '--lucky-elevation-stroke-color', dsh: '--dsw-elevation-stroke-color' },

  // ── Layout specifics ────────────────────────────────────────────
  { token: '--lucky-specific-bubble', dsh: '--dsw-specific-bubble' },
  { token: '--lucky-specific-bubble-highlight', dsh: '--dsw-specific-bubble-highlight' },
  { token: '--lucky-specific-input-major', dsh: '--dsw-specific-input-major' },
  { token: '--lucky-specific-menu', dsh: '--dsw-specific-menu' },
  { token: '--lucky-specific-sidebar-fill', dsh: '--dsw-specific-sidebar-fill' },
  // dsh's sheet declares no `-hover` nav token; the standard interactive
  // hover is the surface its own sidebar rows use.
  { token: '--lucky-specific-sidebar-nav-item-hover', dsh: '--dsw-alias-interactive-bg-hover' },
  { token: '--lucky-specific-sidebar-nav-item-active', dsh: '--dsw-specific-sidebar-nav-item-active' },
  {
    token: '--lucky-specific-sidebar-nav-item-active-accent',
    dsh: '--dsw-specific-sidebar-nav-item-active-accent',
  },

  // ── Palette (static colors) ─────────────────────────────────────
  { token: '--lucky-static-amber-400', dsh: '--dsw-static-amber-400' },
  { token: '--lucky-static-amber-500', dsh: '--dsw-static-amber-500' },
  { token: '--lucky-static-blue-300', dsh: '--dsw-static-blue-300' },
  { token: '--lucky-static-blue-400', dsh: '--dsw-static-blue-400' },
  { token: '--lucky-static-blue-500', dsh: '--dsw-static-blue-500' },
  { token: '--lucky-static-deepseek-400', dsh: '--dsw-static-deepseek-400' },
  { token: '--lucky-static-deepseek-500', dsh: '--dsw-static-deepseek-500' },
  { token: '--lucky-static-deepseek-600', dsh: '--dsw-static-deepseek-600' },
  { token: '--lucky-static-deepseek-700-delete', dsh: '--dsw-static-deepseek-700-delete' },
  { token: '--lucky-static-deepseek-800', dsh: '--dsw-static-deepseek-800' },
  { token: '--lucky-static-green-400', dsh: '--dsw-static-green-400' },
  { token: '--lucky-static-green-500', dsh: '--dsw-static-green-500' },
  { token: '--lucky-static-neutral-00', dsh: '--dsw-static-neutral-00' },
  { token: '--lucky-static-neutral-1000', dsh: '--dsw-static-neutral-1000' },
  { token: '--lucky-static-neutral-400', dsh: '--dsw-static-neutral-400' },
  { token: '--lucky-static-neutral-500', dsh: '--dsw-static-neutral-500' },
  { token: '--lucky-static-neutral-900', dsh: '--dsw-static-neutral-900' },
  { token: '--lucky-static-neutral-bluish-50', dsh: '--dsw-static-neutral-bluish-50' },
  { token: '--lucky-static-neutral-bluish-75', dsh: '--dsw-static-neutral-bluish-75' },
  { token: '--lucky-static-neutral-bluish-200', dsh: '--dsw-static-neutral-bluish-200' },
  { token: '--lucky-static-neutral-bluish-300', dsh: '--dsw-static-neutral-bluish-300' },
  { token: '--lucky-static-neutral-bluish-400', dsh: '--dsw-static-neutral-bluish-400' },
  { token: '--lucky-static-neutral-bluish-500', dsh: '--dsw-static-neutral-bluish-500' },
  { token: '--lucky-static-neutral-bluish-900', dsh: '--dsw-static-neutral-bluish-900' },
  { token: '--lucky-static-neutral-bluish-950', dsh: '--dsw-static-neutral-bluish-950' },
  { token: '--lucky-static-neutral-bluish-1000', dsh: '--dsw-static-neutral-bluish-1000' },
  { token: '--lucky-static-red-400', dsh: '--dsw-static-red-400' },
]

/** The alias sheet emitted from {@link LUCKY_TOKEN_MAP} — one line per mapped
 *  token, so the contract is a readable table rather than a build-time scan. */
function tokenAliases(): string {
  const pinned = LUCKY_TOKEN_MAP.filter(row => row.value !== undefined)
  const rows = LUCKY_TOKEN_MAP.map(({ token, dsh, value }) => value === undefined
    ? `  ${token}: var(${dsh});`
    : `  ${token}: ${value};\n  ${dsh}: var(${token});`)
  // dsh's dark sheet declares its aliases on body[data-ds-dark-theme], which
  // outranks a plain body rule; re-declare every pinned dsh token there too.
  const dark = pinned.length === 0
    ? ''
    : `body[data-ds-dark-theme] {\n${pinned.map(({ token, dsh }) => `  ${dsh}: var(${token});`).join('\n')}\n}\n`
  return `/* Lucky token vocabulary — the default dsh implementation. */\nbody {\n${rows.join('\n')}\n}\n${dark}`
}

/** The sheet Lucky windows load: the default dsh provider plus Lucky's token
 *  aliases. The dsh agents page keeps {@link dshTokenSheets} raw — its own UI
 *  reads the dsh names directly. */
export function tokenSheets(): DshTokenSheets {
  const raw = dshTokenSheets()
  return { css: `${raw.css}\n${tokenAliases()}`, files: raw.files }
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
