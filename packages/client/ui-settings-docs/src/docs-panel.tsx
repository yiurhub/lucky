/** 插件开发文档 — the native console page rendered from the docs manifest. */

import { useEffect, useMemo, useRef, useState } from 'react'
import { EmptyState, SearchInput, Skeleton, useMarkdownLabels } from '@lucky/ui-primitives'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'
import css from './docs-panel.module.css'

interface DocsPage {
  readonly slug: string
  readonly label: string
  readonly title: string
  readonly section: string
  readonly markdown: string
}

interface DocsGroup {
  readonly label: string
  readonly pages: readonly { readonly slug: string; readonly label: string; readonly title: string }[]
}

interface DocsSection {
  readonly id: string
  readonly label: string
  readonly groups: readonly DocsGroup[]
}

interface DocsManifest {
  readonly title: string
  readonly description: string
  readonly nav: readonly { readonly label: string; readonly page: string }[]
  readonly sections: readonly DocsSection[]
  readonly pages: readonly DocsPage[]
}

function manifestUrl(): URL {
  return new URL('plugin-docs/manifest.json', document.baseURI)
}

async function fetchManifest(signal: AbortSignal): Promise<DocsManifest> {
  const response = await fetch(manifestUrl(), { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json() as DocsManifest
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function DocsPanel(): React.JSX.Element {
  const translate = useT(NS)
  const labels = useMarkdownLabels()
  const contentRef = useRef<HTMLElement>(null)
  const [manifest, setManifest] = useState<DocsManifest | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  const [query, setQuery] = useState('')
  const [activeSlug, setActiveSlug] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void fetchManifest(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return
        setManifest(next)
        const fallbackSlug = next.nav.length > 0
          ? next.nav[0].page
          : next.pages.length > 0 ? next.pages[0].slug : ''
        setActiveSlug(current => next.pages.some(page => page.slug === current) ? current : fallbackSlug)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(errorText(cause))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => { controller.abort() }
  }, [reload])

  const pagesBySlug = useMemo(
    () => new Map((manifest?.pages ?? []).map(page => [page.slug, page])),
    [manifest],
  )
  const activePage = activeSlug === '' ? undefined : pagesBySlug.get(activeSlug)
  const activeSection = activePage?.section ?? ''
  const normalizedQuery = query.trim().toLocaleLowerCase()

  const visibleSections = useMemo(() => {
    if (manifest === null) return []
    const matches = (entry: { readonly label: string; readonly title: string; readonly slug: string }): boolean => {
      if (normalizedQuery === '') return true
      const page = pagesBySlug.get(entry.slug)
      return `${entry.label} ${entry.title} ${page?.markdown ?? ''}`.toLocaleLowerCase().includes(normalizedQuery)
    }
    const sections = manifest.sections
      .map(section => ({
        ...section,
        groups: section.groups
          .map(group => ({ ...group, pages: group.pages.filter(matches) }))
          .filter(group => group.pages.length > 0),
      }))
      .filter(section => section.groups.length > 0)
    if (normalizedQuery !== '') return sections
    const current = sections.filter(section => section.id === activeSection)
    return current.length > 0 ? current : sections.slice(0, 1)
  }, [activeSection, manifest, normalizedQuery, pagesBySlug])

  useEffect(() => {
    if (contentRef.current !== null) contentRef.current.scrollTop = 0
  }, [activeSlug])

  const handleContentClick = (event: React.MouseEvent<HTMLElement>): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const anchor = target.closest('a')
    if (!(anchor instanceof HTMLAnchorElement)) return
    const href = anchor.getAttribute('href')
    if (href === null || href === '' || anchor.target === '_blank') return
    if (/^(?:https?:|mailto:)/iu.test(href)) {
      event.preventDefault()
      window.open(href, '_blank', 'noopener,noreferrer')
      return
    }
    if (href.startsWith('#')) return
    const [path] = href.split('#')
    if (path === '') return
    let slug = path
    if (slug.startsWith('/plugin-docs/')) slug = slug.slice('/plugin-docs/'.length)
    else if (slug.startsWith('/')) slug = slug.slice(1)
    if (slug.endsWith('.md')) slug = slug.slice(0, -3)
    try {
      slug = decodeURIComponent(slug)
    } catch {
      return
    }
    if (!pagesBySlug.has(slug)) return
    event.preventDefault()
    setActiveSlug(slug)
    setQuery('')
  }

  return (
    <section className="panel-page">
      <div className={css.docs}>
        <header className={css.top}>
          <div className={css.brand}>
            <strong>{manifest?.title ?? translate('panel.title')}</strong>
            {manifest === null ? null : <span>{manifest.description}</span>}
          </div>
          {manifest === null ? null : (
            <nav className={css.topNav} aria-label={translate('panel.nav')}>
              {manifest.nav.map((item) => {
                const destination = pagesBySlug.get(item.page)
                const active = destination?.section === activeSection
                return (
                  <button
                    key={item.page}
                    type="button"
                    className={active ? `${css.topTab} ${css.topTabActive}` : css.topTab}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      setActiveSlug(item.page)
                      setQuery('')
                    }}
                  >
                    {item.label}
                  </button>
                )
              })}
            </nav>
          )}
        </header>
        {loading ? (
          <div className={css.loading} role="status" aria-busy="true">
            <Skeleton height={18} width={180} />
            <Skeleton height={12} width="72%" />
            <Skeleton height={12} width="64%" />
            <Skeleton height={12} width="78%" />
          </div>
        ) : error !== null ? (
          <div className={css.message}>
            <EmptyState
              variant="error"
              title={translate('panel.error')}
              hint={error}
              action={{ label: translate('panel.retry'), onClick: () => { setReload(value => value + 1) } }}
            />
          </div>
        ) : manifest === null ? null : (
          <div className={css.body}>
            <aside className={css.sidebar}>
              <SearchInput
                value={query}
                onValueChange={setQuery}
                placeholder={translate('search.placeholder')}
                aria-label={translate('search.placeholder')}
                size="sm"
              />
              <nav className={css.pages} aria-label={translate('panel.nav')}>
                {visibleSections.length === 0 ? (
                  <div className={css.noResults}>{translate('search.empty')}</div>
                ) : visibleSections.map(section => (
                  <div key={section.id} className={css.section}>
                    {section.groups.map(group => (
                      <div key={group.label} className={css.group}>
                        <div className={css.groupLabel}>{group.label}</div>
                        {group.pages.map((entry) => {
                          const active = entry.slug === activeSlug
                          return (
                            <button
                              key={entry.slug}
                              type="button"
                              className={active ? `${css.pageLink} ${css.pageLinkActive}` : css.pageLink}
                              aria-current={active ? 'page' : undefined}
                              onClick={() => { setActiveSlug(entry.slug) }}
                            >
                              {entry.label}
                            </button>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                ))}
              </nav>
            </aside>
            <main className={css.content} ref={contentRef} onClick={handleContentClick}>
              {activePage === undefined ? (
                <div className={css.message}>
                  <EmptyState variant="empty" title={translate('panel.notFound')} />
                </div>
              ) : (
                <article className={css.markdown} aria-label={activePage.title}>
                  <MarkdownText text={activePage.markdown} labels={labels} />
                </article>
              )}
            </main>
          </div>
        )}
      </div>
    </section>
  )
}
