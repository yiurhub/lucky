// Lucky-only add-plugin action: search npm for packages tagged `lucky-agent`
// and hand the chosen package to dsh's own install dialog (`installFrom`),
// so the check / progress / build-approval flow is dsh's.

import { useEffect, useState, type ReactNode } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { Button, IconSearchOutlineRegular, IconWarningOutlineRegular, Input, MenuItemButton, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { invokeOrNull } from '@lucky/client-runtime/remote/index.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import dshCss from '@deepseek-ai/dsh-client-ui-plugin-manager/src/client/PluginManagerPage.module.css'
import { NS } from './locales.js'

export interface SearchHit {
  id: string
  version?: string
  description?: string
  publisher?: string
}

function errorText(error: unknown): string {
  return localizedError(error)
}

/** The add-plugin menu row contributed through dsh's `plugins.add.actions` slot. */
export function LuckySearchMenuItem({ onSelect }: { onSelect: () => void }): ReactNode {
  const t = useT(NS)
  return (
    <MenuItemButton icon={<IconSearchOutlineRegular size={14} />} onSelect={onSelect}>
      <span className={dshCss.addMenuItem}>
        <span>{t('search.menu')}</span>
        <span className={dshCss.addMenuDescription}>{t('search.menuDescription')}</span>
      </span>
    </MenuItemButton>
  )
}

/** Search dialog: lucky's npm search, rendered with dsh's modal + install
 *  dialog CSS; a hit delegates to dsh's install dialog through `onInstall`. */
export function LuckySearchDialog({
  open,
  onClose,
  onInstall,
}: {
  open: boolean
  onClose: () => void
  onInstall: (hit: SearchHit) => void
}): ReactNode {
  const t = useT(NS)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setQuery('')
    setHits(null)
    setBusy(false)
    setError('')
  }, [open])

  const search = async (): Promise<void> => {
    const value = query.trim()
    if (value === '' || busy) return
    setBusy(true)
    setError('')
    try {
      const body = await invokeOrNull<{ plugins?: SearchHit[] }>('plugins.search', { q: value })
      if (body === null) throw new Error(t('search.failed'))
      setHits(Array.isArray(body.plugins) ? body.plugins : [])
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      title={t('search.title')}
      closeLabel={t('common.close')}
      description={t('search.description')}
      className={dshCss.installDialog}
      contentClassName={dshCss.installContent}
      onClose={onClose}
      footer={(
        <Button
          variant="primary"
          className={dshCss.wide}
          disabled={busy || query.trim() === ''}
          aria-busy={busy}
          onClick={() => { void search() }}
        >
          {t('search.action')}
        </Button>
      )}
    >
      <div className={dshCss.installBody}>
        <div className={dshCss.installField}>
          <Input
            type="text"
            autoFocus
            value={query}
            placeholder={t('search.placeholder')}
            disabled={busy}
            aria-label={t('search.aria')}
            onChange={(event) => { setQuery(event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && query.trim() !== '' && !busy) void search()
            }}
          />
        </div>
        {error === '' ? null : (
          <p className={dshCss.inputError} role="alert">
            <IconWarningOutlineRegular size={14} aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}
        {hits === null ? null : hits.length === 0 ? (
          <p className={dshCss.installLocation}>{t('search.noResults')}</p>
        ) : (
          <div className={dshCss.guide} data-lucky-search-results>
            <ol className={dshCss.guideList}>
              {hits.map(hit => (
                <li key={hit.id} className={dshCss.guideItem}>
                  <div className={dshCss.guideMain}>
                    <span className={dshCss.guideTitle}>
                      {hit.id}
                      {hit.version === undefined || hit.version === '' ? null : (
                        <span className={dshCss.guideExampleLabel}> · v{hit.version}</span>
                      )}
                    </span>
                    {hit.description === undefined || hit.description === '' ? null : (
                      <span className={dshCss.guideExample}>{hit.description}</span>
                    )}
                  </div>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => { onInstall(hit) }}>
                    {t('search.install')}
                  </Button>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </Modal>
  )
}
