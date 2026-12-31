// About panel — version + runtime state + keyboard shortcuts +
// destructive "reset to defaults" with a confirm modal.

import { useEffect, useState } from 'react'
import { DataRow, Button, Modal, Skeleton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import css from './about-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useStores, useUIActions } from '@lucky/client-runtime/stores/index.js'
import { defaultClientSettings, updateSettings } from '@lucky/client-runtime/stores/index.js'
import { type ShellInfo, shell } from '@lucky/client-runtime/host.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

export function AboutPanel(): React.JSX.Element {
  const t = useT(NS)
  const { ui, personas } = useStores()
  const [uiState] = ui
  const [personasState] = personas
  const uiActions = useUIActions()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [info, setInfo] = useState<ShellInfo | null>(null)

  useEffect(() => {
    let cancelled = false
    if (shell === null) return
    void shell.system.info().then((i) => {
      if (!cancelled) setInfo(i)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const s = uiState.settings
  const p = personasState.current

  async function doReset(): Promise<void> {
    const def = defaultClientSettings()
    await updateSettings(def)
    setConfirmOpen(false)
    uiActions.toast(t('reset.toast'), 3000)
  }

  return (
    <>
      {/* No wrapping Card — flat page: section heads + inset groups. */}
      <section className="panel-page">
        <header className="panel-page-head">
          <div className="panel-page-title">
            <h3>{t('panel.title')}</h3>
            <span className="panel-page-sub">{t('panel.subtitle')}</span>
          </div>
        </header>

        <div className={m('about-section')}>
          <div className="skills-zone-head">
            <span className="skills-zone-eyebrow">{t('section.version')}</span>
          </div>
          <div className="ui-group">
            <DataRow
              label={
                <span className={m('about-title')}>
                  <span className={m('about-title-logo')} aria-hidden>
                    <Icon name="sparkles" size={13} />
                  </span>
                  lucky-live2d
                </span>
              }
              value={info ? `v${info.version}` : <Skeleton height={13} width={64} />}
            />
            <DataRow
              label={t('row.platform')}
              value={
                info ? (
                  `electron ${info.electron} · node ${info.node} · ${info.platform}`
                ) : (
                  <Skeleton height={13} width={210} />
                )
              }
            />
          </div>
        </div>

        <div className={m('about-section')}>
          <div className="skills-zone-head">
            <span className="skills-zone-eyebrow">{t('section.runtime')}</span>
          </div>
          <div className="ui-group">
            <DataRow label={t('row.baseUrl')} value={s?.baseUrl ?? '—'} />
            <DataRow label={t('row.session')} value={s?.sessionId ?? '—'} />
            <DataRow label={t('row.persona')} value={p ? `${p.name} (${p.id})` : '—'} />
            <DataRow label={t('row.voice')} value={p?.voice ?? '—'} />
          </div>
        </div>

        <div className={m('about-section')}>
          <div className="skills-zone-head">
            <span className="skills-zone-eyebrow">{t('section.hotkeys')}</span>
          </div>
          <div className="ui-group">
            <DataRow label={t('hotkey.doubleClickLabel')} value={t('hotkey.doubleClickValue')} />
            <DataRow label={t('hotkey.escLabel')} value={t('hotkey.escValue')} />
            <DataRow label={t('hotkey.enterLabel')} value={t('hotkey.enterValue')} />
            <DataRow label={t('hotkey.shiftEnterLabel')} value={t('hotkey.shiftEnterValue')} />
            <DataRow label={t('hotkey.rightClickLabel')} value={t('hotkey.rightClickValue')} />
          </div>
        </div>

        <div className={m('about-section')}>
          <div className="skills-zone-head">
            <span className="skills-zone-eyebrow is-danger">{t('section.danger')}</span>
          </div>
          <div className="ui-group">
            <DataRow
              label={t('reset.label')}
              hint={t('reset.hint')}
              trailing={
                <Button variant="danger" onClick={() => { setConfirmOpen(true) }}>
                  <Icon name="reset" size={14} /> {t('reset.action')}
                </Button>
              }
            />
          </div>
        </div>
      </section>

      <Modal
        open={confirmOpen}
        title={t('reset.confirmTitle')}
        confirmLabel={t('reset.action')}
        confirmVariant="danger"
        onConfirm={() => void doReset()}
        onOpenChange={() => { setConfirmOpen(false) }}
      >
        <p>
          {t('reset.confirmBody1')}
        </p>
        <p>{t('reset.confirmBody2')}</p>
      </Modal>
    </>
  )
}
