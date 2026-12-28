/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOTS = ['packages/client', 'apps/web/src']

/** Client CSS files (skipping builds and dependencies). */
function cssFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'lib'].includes(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...cssFiles(path))
    else if (entry.name.endsWith('.css')) out.push(path)
  }
  return out
}

const FULL_ROUND = /^(?:50%|100%|999(?:9)?px|var\(--r-pill\))$/

describe('corner-shape opt-outs', () => {
  it('pairs every full-round border-radius with corner-shape: round', () => {
    const missing: string[] = []
    for (const root of ROOTS) {
      for (const file of cssFiles(root)) {
        const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, ' ')
        for (const [, sel = '', body = ''] of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
          if (sel.trim().startsWith('@') || /^(?:from|to|\d+%)/.test(sel.trim())) continue
          const radii = [...body.matchAll(/border-radius\s*:\s*([^;{}]+)/gu)].map(m => m[1].trim())
          if (!radii.some(v => FULL_ROUND.test(v))) continue
          if (!/corner-shape\s*:\s*round\b/.test(body)) missing.push(`${file}: ${sel.trim().split('\n').pop()}`)
        }
      }
    }
    expect(missing).toEqual([])
  })
})
