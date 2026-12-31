/// <reference types="node" />
// Contract guards for the provider modal's layout and control scale: the TTS
// preset editor spans the full card row, the code editor's focus ring follows
// the rounded shell, and form controls keep the primitive size scale instead
// of per-surface height overrides.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (rel: string): string =>
  readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, ' ')

const providersCss = read('../src/providers-panel.module.css')
const consolePanelsCss = read('../../ui-window/src/style-console-panels.css')
const consoleCss = read('../../ui-window/src/style-console.css')
const addModalTsx = read('../src/providers/provider-add-modal.tsx')

describe('provider modal layout and control scale', () => {
  it('opens the TTS preset editor as a full-card in-place panel with a filling editor', () => {
    expect(providersCss).toMatch(/:global\(\.tce-model-row\)\.tce-model-row-full\s*\{[^}]*grid-template-columns:\s*1fr/)
    expect(providersCss).toMatch(/\.tce-preset-editor\s*\{[^}]*height:\s*min\(/s)
    expect(addModalTsx).toContain('PresetEditorPanel')
    expect(addModalTsx).toMatch(/<CodeEditor\s+fill\b/)
    expect(addModalTsx).not.toContain('tce-preset-fill')
    expect(consolePanelsCss).toMatch(/\.ui-code-editor\.is-fill\s*\{[^}]*flex:\s*1 1 auto/s)
  })

  it('keeps the live preview at full height with middle ellipsis and click-copy id', () => {
    expect(consolePanelsCss).toMatch(/\.tce-preview\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/s)
    expect(consolePanelsCss).toMatch(/\.tce-preview-id-head\s*\{[^}]*text-overflow:\s*ellipsis/s)
    expect(consolePanelsCss).toMatch(/\.tce-preview-val\s*\{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/s)
    expect(addModalTsx).toContain('navigator.clipboard.writeText')
    expect(addModalTsx).toContain('EngineIdValue')
  })

  it('keeps the code editor focus ring on the rounded shell', () => {
    expect(consolePanelsCss).toMatch(/\.ui-code-editor\s*\{[^}]*border-radius:\s*var\(--r-md\)[^}]*overflow:\s*hidden/s)
    expect(consolePanelsCss).toMatch(/\.ui-code-editor:focus-within\s*\{[^}]*border-color:[^}]*box-shadow:\s*inset/s)
    const focusedRule = consolePanelsCss.match(/\.ui-code-editor \.cm-editor\.cm-focused[^{]*\{([^}]*)\}/u)
    expect(focusedRule?.[1]).toMatch(/box-shadow:\s*none/)
    expect(focusedRule?.[1]).toMatch(/outline:\s*none/)
    expect(consolePanelsCss).not.toMatch(/\.cm-editor\.cm-focused\s*\{[^}]*box-shadow:\s*inset/s)
  })

  it('uses field-variant dropdowns for every provider form value', () => {
    const dropdowns = addModalTsx.match(/<Dropdown\b/gu) ?? []
    const fieldDropdowns = addModalTsx.match(/variant="field"/gu) ?? []
    expect(dropdowns.length).toBeGreaterThan(0)
    expect(fieldDropdowns).toHaveLength(dropdowns.length)
  })

  it('pins the collapsed model summary to the 32px control row scale', () => {
    const summary = providersCss.match(/\.tce-model-summary\s*\{([^}]*)\}/u)
    expect(summary?.[1]).toMatch(/height:\s*32px/)
    expect(summary?.[1]).toMatch(/border-radius:\s*8px/)
    expect(providersCss).toMatch(/\.tce-model-summary-id\s*\{[^}]*13px\/20px/s)
    expect(providersCss).toMatch(/\.tce-model-summary-name\s*\{[^}]*12px\/18px/s)
    expect(consolePanelsCss).toMatch(/\.tce-model-row \.ui-field-label\s*\{[^}]*11px\/14px/s)
  })

  it('hides the empty multi-select tag slot so single values align left', () => {
    expect(consolePanelsCss).toMatch(/\.ui-dropdown-tags:empty\s*\{\s*display:\s*none;?/)
    expect(consolePanelsCss).toMatch(/\.ui-dropdown-value\s*\{[^}]*flex:\s*1 1 auto/s)
    expect(consolePanelsCss).toMatch(/\.ui-dropdown-trigger\s*\{[^}]*text-align:\s*left/s)
  })

  it('aligns in-form buttons to the 32px field height through the shared size', () => {
    expect(addModalTsx).toContain('size="field"')
    expect(addModalTsx).not.toContain('size="md"')
    expect(consoleCss).toMatch(/button\.ui-btn\.is-field,\s*\.ui-btn\.is-field\s*\{[^}]*height:\s*32px/s)
    expect(consoleCss).toMatch(/\.ui-btn\.danger\.is-field\s*\{[^}]*height:\s*32px/s)
  })

  it('leaves no per-surface control height overrides or legacy model-row rules', () => {
    expect(providersCss).not.toMatch(/height:\s*36px/)
    expect(providersCss).not.toMatch(/\.tce-model-head\s*:global\(\.ui-dropdown-trigger\)/)
    expect(providersCss).not.toMatch(/\.tce-model :global\(\.ui-field-control\)/)
    expect(consolePanelsCss).not.toContain('.tce-model-row:first-of-type')
    expect(consolePanelsCss).not.toContain('.tce-model-row .ui-input')
  })
})
