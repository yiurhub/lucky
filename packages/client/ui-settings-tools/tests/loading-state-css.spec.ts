/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const readCss = (rel: string): string =>
  readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, ' ')
const readTsx = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')

const toolsCss = readCss('../../ui-window/src/style-console-panels.css')
const skillsTsx = readTsx('../src/tools/skills-tab.tsx')
const mcpTsx = readTsx('../src/tools/mcp-tab.tsx')
const providersTsx = readTsx('../../ui-settings-providers/src/providers-panel.tsx')

describe('list loading state contract', () => {
  it('uses the shared LoadingIndicator with its default size in page headers', () => {
    for (const source of [skillsTsx, mcpTsx, providersTsx]) {
      const match = /skills-zone-head[\s\S]{0,500}?(<LoadingIndicator(?:\s[^>]*)?>)/u.exec(source)
      expect(match?.[1]).toBe('<LoadingIndicator />')
    }
  })

  it('animates row skeletons with the shared compositor sheen and reduced-motion branch', () => {
    expect(toolsCss).toMatch(/\.is-skeleton\s+\.sk-line::after[\s\S]*?animation:\s*sk-sheen\s+[\d.]+s\s+ease-in-out\s+infinite/u)
    expect(toolsCss).toMatch(/\.hit-card\.is-skeleton\s+\.sk-tile::after[\s\S]*?animation:\s*sk-sheen\s+[\d.]+s\s+ease-in-out\s+infinite/u)
    expect(toolsCss).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*?\.hit-card\.is-skeleton\s+\.sk-tile::after\s*\{\s*animation:\s*none/u)
  })
})
