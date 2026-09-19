// Extract the renderer's remaining shared surface into client packages:
// ui-theme (the token map + theme runtime), ui-components (the app widgets and
// the icon set), live2d-stage (the pet's model runtime) and ui-settings (the
// console). Moves first so relative imports inside each tree stay valid, then
// rewrites every cross-package specifier in one pass.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const R = 'apps/desktop/renderer'
const C = 'packages/client'

const MOVES = [
  [`${R}/ui/theme.ts`, `${C}/ui-theme/src/theme.ts`],
  [`${R}/dsh-theme.css`, `${C}/ui-theme/src/dsh-theme.css`],
  [`${R}/components`, `${C}/ui-components/src`],
  [`${R}/icons`, `${C}/ui-components/src/icons`],
  [`${R}/live2d`, `${C}/live2d-stage/src`],
  [`${R}/ui/settings`, `${C}/ui-settings/src`],
  [`${R}/assets/platforms`, `${C}/ui-settings/src/assets/platforms`],
]

for (const [from, to] of MOVES) {
  if (!existsSync(from)) throw new Error(`missing source: ${from}`)
  mkdirSync(dirname(to), { recursive: true })
  renameSync(from, to)
  console.log(`moved ${from} -> ${to}`)
}

// The moved trees now sit inside packages, where a `@renderer/*` specifier is
// an alias into another tree — each one becomes the package import it means.
const RULES = [
  ['@renderer/components/form-modal', '@lucky/ui-components/form-modal/index.js'],
  ['@renderer/components/icon-picker', '@lucky/ui-components/icon-picker.js'],
  ['@renderer/components/heartbeat-dot', '@lucky/ui-components/heartbeat-dot.js'],
  ['@renderer/components/inspector-seal', '@lucky/ui-components/inspector-seal.js'],
  ['@renderer/components/provider-icon', '@lucky/ui-components/provider-icon.js'],
  ['@renderer/components/action-panel', '@lucky/ui-components/action-panel.js'],
  ['@renderer/components/bubble-overlay', '@lucky/ui-components/bubble-overlay.js'],
  ['@renderer/components/toast', '@lucky/ui-components/toast.js'],
  ['@renderer/icons/extracted/metadata', '@lucky/ui-components/icons/extracted/metadata.js'],
  ['@renderer/icons/extracted', '@lucky/ui-components/icons/extracted/index.js'],
  ['@renderer/ui/theme', '@lucky/ui-theme'],
  ['@renderer/live2d/stage-component', '@lucky/live2d-stage/stage-component.js'],
  ['@renderer/live2d/stage', '@lucky/live2d-stage/stage.js'],
]

// Inside the packages themselves the icon set and the assets are siblings, and
// `@renderer/assets/platforms/x.svg` is the console's own gateway icon.
const PACKAGE_LOCAL = [
  [/['"]@renderer\/icons\/([^'"]+)['"]/gu, (m, sub) => `'./icons/${sub}${sub.endsWith('.js') ? '' : '.js'}'`],
  [/['"]@renderer\/assets\/platforms\/([^'"]+)['"]/gu, (m, sub) => `'../assets/platforms/${sub}'`],
]

const roots = [R, `${C}/ui-theme/src`, `${C}/ui-components/src`, `${C}/live2d-stage/src`, `${C}/ui-settings/src`]
const files = []
for (const root of roots) {
  if (!existsSync(root)) continue
  ;(function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.(?:tsx?|css)$/u.test(entry.name)) files.push(path)
    }
  })(root)
}

let changed = 0
for (const file of files) {
  const before = readFileSync(file, 'utf8')
  let after = before
  for (const [from, to] of RULES) {
    after = after.split(`'${from}'`).join(`'${to}'`).split(`'${from}/`).join(`'${to.replace(/\.js$/u, '')}/`)
  }
  if (!file.startsWith(R)) {
    for (const [pattern, replace] of PACKAGE_LOCAL) after = after.replace(pattern, replace)
  }
  if (after === before) continue
  writeFileSync(file, after)
  changed++
}
console.log(`rewrote ${changed} of ${files.length} files`)

// The renderer's own entries import the token map by relative path today.
for (const entry of [`${R}/main.tsx`, `${R}/entries/ask.tsx`, `${R}/entries/approval.tsx`]) {
  const before = readFileSync(entry, 'utf8')
  const after = before.replace(/from '\.\.?\/(?:\.\.\/)?dsh-theme\.css'/u, "from '@lucky/ui-theme/dsh-theme.css'").replace(/^import '\.\.?\/(?:\.\.\/)?dsh-theme\.css'$/mu, "import '@lucky/ui-theme/dsh-theme.css'")
  if (after !== before) {
    writeFileSync(entry, after)
    console.log(`repointed ${entry}`)
  } else {
    console.log(`WARN: no dsh-theme.css import rewritten in ${entry}`)
  }
}

// Empty leftovers.
for (const dir of [`${R}/ui`, `${R}/assets`, `${R}/components`, `${R}/icons`, `${R}/live2d`]) {
  try {
    rmSync(dir, { recursive: true })
  } catch {
    /* still has content — the extraction did not finish */
  }
}
console.log('renderer now:', readdirSync(R).join(' '))
