/** Assemble the plugin guide's markdown pages into the manifest the console's
 *  native Plugin Dev page reads from the same web dist as the app. */

import { readFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'

const LINK = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu
const FENCE = /```[\s\S]*?```|~~~[\s\S]*?~~~/gu

/**
 * Read one markdown page and normalize its source for the client renderer.
 * @param {string} docsRoot - Repository docs directory.
 * @param {string} slug - Page slug below docs/ without `.md`.
 * @returns {string} Markdown source without BOM or front matter.
 */
function readPage(docsRoot, slug) {
  const source = readFileSync(join(docsRoot, `${slug}.md`), 'utf8')
  return source.replace(/^\uFEFF/u, '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, '').trim()
}

/**
 * Resolve one internal markdown link to a docs page slug.
 * @param {string} fromSlug - Slug of the page carrying the link.
 * @param {string} href - Link destination.
 * @param {ReadonlySet<string>} slugs - Every valid page slug.
 * @returns {string} Target slug.
 */
function resolveLink(fromSlug, href, slugs) {
  const raw = href.split('#')[0]
  if (raw === '' || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu.test(href)) return ''
  let path = raw
  if (path.startsWith('/plugin-docs/')) path = path.slice('/plugin-docs/'.length)
  else if (path.startsWith('/')) path = path.slice(1)
  else path = posix.normalize(join(posix.dirname(fromSlug), path))
  if (path.endsWith('.md')) path = path.slice(0, -3)
  if (!slugs.has(path)) throw new Error(`docs link ${href} in ${fromSlug}.md does not name a page`)
  return path
}

/**
 * Build the documentation manifest from markdown sources and site navigation.
 * @param {object} site - Site structure (`title`, `description`, `nav`, `sections`).
 * @param {string} [docsRoot] - Repository docs directory.
 * @returns {{ title: string, description: string, nav: Array<{ label: string, page: string }>, sections: Array<{ id: string, label: string, groups: Array<{ label: string, pages: Array<{ slug: string, label: string, title: string }> }> }>, pages: Array<{ slug: string, label: string, title: string, section: string, markdown: string }> }} Manifest payload.
 */
export function buildDocsManifest(site, docsRoot = join(import.meta.dirname, '..', 'docs')) {
  const pages = []
  const slugs = new Set()
  const titles = new Map()
  for (const section of site.sections) {
    for (const group of section.groups) {
      for (const entry of group.pages) {
        if (slugs.has(entry.slug)) throw new Error(`docs page ${entry.slug} is listed more than once`)
        slugs.add(entry.slug)
        const markdown = readPage(docsRoot, entry.slug)
        const title = /^#\s+(.+)$/mu.exec(markdown)?.[1]?.trim() ?? entry.label
        titles.set(entry.slug, title)
        pages.push({ slug: entry.slug, label: entry.label, title, section: section.id, markdown })
      }
    }
  }
  for (const page of pages) {
    const text = page.markdown.replace(FENCE, '')
    for (const match of text.matchAll(LINK)) {
      resolveLink(page.slug, match[1], slugs)
    }
  }
  const nav = site.nav.map((item) => {
    if (!slugs.has(item.page)) throw new Error(`docs nav ${item.label} names missing page ${item.page}`)
    return { label: item.label, page: item.page }
  })
  const sections = site.sections.map(section => ({
    id: section.id,
    label: section.label,
    groups: section.groups.map(group => ({
      label: group.label,
      pages: group.pages.map(entry => ({
        slug: entry.slug,
        label: entry.label,
        title: titles.get(entry.slug) ?? entry.label,
      })),
    })),
  }))
  return { title: site.title, description: site.description, nav, sections, pages }
}
