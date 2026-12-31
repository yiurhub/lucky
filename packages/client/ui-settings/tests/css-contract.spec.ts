/// <reference types="node" />
// Contract guards for settings-console CSS-module scoping and control labels.
// These regressions are invisible to typecheck: a `:global(...)` selector or a
// literal class name still compiles, it just silently stops matching the
// hashed class the component renders.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))

function read(rel: string): string {
  return readFileSync(join(REPO, rel), 'utf8')
}

function filesUnder(dir: string, suffix: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(REPO, dir), { withFileTypes: true })) {
    if (['node_modules', 'dist', 'lib'].includes(entry.name)) continue
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) filesUnder(rel, suffix, out)
    else if (entry.name.endsWith(suffix)) out.push(rel)
  }
  return out
}

const panelRoots = readdirSync(join(REPO, 'packages/client'), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && /^ui-(settings|window)-/.test(entry.name))
  .map(entry => `packages/client/${entry.name}`)

describe('settings console CSS scoping contract', () => {
  it('keeps permission group palette selectors module-scoped', () => {
    const css = read('packages/client/ui-settings-permissions/src/permissions-panel.module.css')
    expect(css).not.toMatch(/:global\(\.perm-group--/)
    expect(css).toMatch(/\.perm-group--allow \.perm-group-eyebrow \{[^}]*state-business-primary/)
    expect(css).toMatch(/\.perm-group--ask\s+\.perm-group-eyebrow \{[^}]*state-warn-label/)
    expect(css).toMatch(/\.perm-group--deny\s+\.perm-group-eyebrow \{[^}]*state-error-primary/)
  })

  it('targets the global .is-cached class on cached-panel animation overrides', () => {
    for (const rel of [
      'packages/client/ui-settings-general/src/general-panel.module.css',
      'packages/client/ui-settings-personas/src/personas-panel.module.css',
    ]) {
      const css = read(rel)
      expect(css).toContain(':global(.settings-panel-scroll.is-cached)')
      expect(css).not.toContain(':global(.settings-panel-scroll).is-cached')
    }
  })

  it('renders usage stats table alignment classes through the module scoper', () => {
    for (const rel of [
      'packages/client/ui-settings-usage/src/usage/model-stats-table.tsx',
      'packages/client/ui-settings-usage/src/usage/provider-stats-table.tsx',
    ]) {
      const src = read(rel)
      expect(src).not.toMatch(/className="(?:left|right|left mono)"/)
      expect(src).toContain("m('left')")
      expect(src).toContain("m('right')")
    }
  })

  it('uses lucky alias tokens instead of literal colors in owned feature stylesheets', () => {
    for (const rel of [
      'packages/client/chat/src/generative-ui/gu.css',
      'packages/client/ui-settings-tools/src/tools-panel.module.css',
    ]) {
      const css = read(rel).replace(/\/\*[\s\S]*?\*\//gu, ' ')
      expect(css, rel).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/iu)
    }
    const gu = read('packages/client/chat/src/generative-ui/gu.css')
    expect(gu).toMatch(/\.gu-action-button\.is-primary\s*\{[^}]*--lucky-alias-button-primary-fill/s)
    expect(gu).toMatch(/\.gu-action-button\.is-primary:hover\s*\{[^}]*--lucky-alias-button-primary-hover/s)
    expect(gu).toMatch(/\.gu-action-button\.is-primary:active\s*\{[^}]*--lucky-alias-button-primary-dimmed/s)
    const tools = read('packages/client/ui-settings-tools/src/tools-panel.module.css')
    expect(tools).toMatch(/\.is-flash-ok \.reg-card-flash\s*\{[^}]*--lucky-alias-state-success-primary/s)
    expect(tools).toMatch(/\.is-flash-err \.reg-card-flash\s*\{[^}]*--lucky-alias-state-error-primary/s)
  })

  it('gives every panel Toggle a non-empty accessible label', () => {
    const offenders: string[] = []
    for (const root of panelRoots) {
      for (const rel of filesUnder(root, '.tsx')) {
        const src = read(rel)
        for (const match of src.matchAll(/<Toggle\b[\s\S]*?\/>/gu)) {
          if (/\blabel\s*=\s*(?:""|\{''\}|\{""\})/u.test(match[0])) offenders.push(`${rel}: ${match[0].replace(/\s+/gu, ' ').slice(0, 120)}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
