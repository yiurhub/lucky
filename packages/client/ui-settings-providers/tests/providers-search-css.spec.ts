/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const readCss = (rel: string): string =>
  readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, ' ')
const readTsx = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')

const searchCss = readCss('../../ui-primitives/src/search-input.module.css')
const providersCss = readCss('../src/providers-panel.module.css')
const skeletonCss = readCss('../../ui-window/src/style-console-panels.css')
const providersTsx = readTsx('../src/providers-panel.tsx')
const addModalTsx = readTsx('../src/providers/provider-add-modal.tsx')
const providerLocalesTsx = readTsx('../src/providers/locales.ts')
const presetTsx = readTsx('../src/providers/provider-preset-selector.tsx')
const iconPickerTsx = readTsx('../../ui-components/src/icon-picker.tsx')

describe('search + skeleton CSS contracts', () => {
  it('shared SearchInput reuses the system dsh-field with a single focus border', () => {
    expect(searchCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i)
    expect(searchCss).not.toMatch(/:focus-within|\.field:has\(\.input:focus-visible\)/)
    expect(searchCss).toMatch(/@media \(prefers-reduced-motion: reduce\)/)
    const tsx = readTsx('../../ui-primitives/src/search-input.tsx')
    expect(tsx).toContain("'dsh-field'")
    expect(tsx).toContain("'dsh-field--sm'")
  })

  it('providers search surface uses the shared SearchInput, not ad-hoc inputs', () => {
    expect(providersTsx).toContain('<SearchInput')
    expect(providersTsx).not.toContain('<TextInput')
    expect(presetTsx).toContain('<SearchInput')
    expect(presetTsx).not.toContain('<TextInput')
    expect(addModalTsx).toContain('<SearchInput')
    expect(iconPickerTsx).toContain('<SearchInput')
  })

  it('provider loading skeleton wears the real list class for footprint parity', () => {
    expect(providersTsx).toContain('className="hit-list is-providers"')
    expect(skeletonCss).toMatch(/\.hit-list\.is-providers\s*\{\s*--hit-card-h:\s*168px/)
    expect(skeletonCss).toMatch(/\.hit-list\s*\{[^}]*gap:\s*8px/s)
    expect(providersTsx).toContain('rowHeight={PROVIDER_ROW_PX}')
  })

  it('search/catalog loading states use adaptive neutral skeletons', () => {
    expect(presetTsx).toContain('<AdaptiveGridSkeleton')
    expect(presetTsx).toContain('renderItem=')
    expect(iconPickerTsx).toContain('<AdaptiveGridSkeleton')
    expect(providerLocalesTsx).toContain('正在获取可用模型')
    expect(addModalTsx).toContain("t('discover.ariaLoading')")
    expect(addModalTsx).toContain('aria-busy')
    expect(skeletonCss).toMatch(/prefers-reduced-motion: reduce[\s\S]*\.is-skeleton/)
  })

  it('providers preset/icon grids and actions stay responsive at narrow widths', () => {
    expect(providersCss).toContain('minmax(min(150px, 100%), 1fr)')
    expect(providersCss).toMatch(/@media \(max-width: 720px\)[\s\S]*\.providers-filter/)
    expect(providersCss).toContain('.providers-panel :global(.panel-page-actions) { flex-wrap: wrap; }')
  })
})
