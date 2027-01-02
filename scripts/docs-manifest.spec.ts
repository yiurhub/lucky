import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { DocsSiteConfig } from './docs-manifest.mjs'
import { buildDocsManifest } from './docs-manifest.mjs'

const site = JSON.parse(readFileSync(fileURLToPath(new URL('../docs/site.json', import.meta.url)), 'utf8')) as DocsSiteConfig

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('buildDocsManifest', () => {
  it('packages every configured docs markdown page and navigation entry', () => {
    const manifest = buildDocsManifest(site)
    expect(manifest.title).toBe('Lucky 插件开发')
    expect(manifest.pages.length).toBe(28)
    expect(manifest.pages.find(page => page.slug === 'guide/getting-started')?.markdown).toContain('# 快速开始')
    expect(manifest.sections.find(section => section.id === 'api')?.groups[0]?.pages).toHaveLength(9)
  })

  it('rejects a markdown link that names no configured page', () => {
    const root = mkdtempSync(join(tmpdir(), 'lucky-docs-manifest-'))
    roots.push(root)
    mkdirSync(join(root, 'guide'), { recursive: true })
    writeFileSync(join(root, 'guide/one.md'), '# One\n\nSee [missing](/guide/two).\n')
    const broken = {
      title: 'Docs',
      description: '',
      nav: [{ label: 'Guide', page: 'guide/one' }],
      sections: [{
        id: 'guide',
        label: 'Guide',
        groups: [{ label: 'Start', pages: [{ slug: 'guide/one', label: 'One' }] }],
      }],
    }
    expect(() => buildDocsManifest(broken, root)).toThrow('docs link /guide/two in guide/one.md does not name a page')
  })
})
