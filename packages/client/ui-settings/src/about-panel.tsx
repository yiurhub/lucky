// About panel — version + runtime state + keyboard shortcuts +
// destructive "reset to defaults" with a confirm modal.

import { useEffect, useState } from 'react'
import { DataRow, Button, Modal, Skeleton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { getVoiceId } from '@lucky/contracts/types.js'
import css from './about-panel.module.css'
import { makeScoped } from './scoped'
import { useStores, useUIActions } from '@lucky/client-runtime/stores/index.js'
import { defaultClientSettings, updateSettings } from '@lucky/client-runtime/stores/index.js'
import { type ShellInfo, shell } from '@lucky/client-runtime/host.js'

const m = makeScoped(css)

export function AboutPanel(): React.JSX.Element {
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
  const activePreset = s?.ttsPresets.find(x => x.id === s.ttsActivePresetId)

  async function doReset(): Promise<void> {
    const def = defaultClientSettings()
    await updateSettings(def)
    setConfirmOpen(false)
    uiActions.toast('已恢复默认设置', 3000)
  }

  return (
    <>
      {/* No wrapping Card — flat page: section heads + inset groups. */}
      <section className="panel-page">
        <header className="panel-page-head">
          <div className="panel-page-title">
            <h3>关于</h3>
            <span className="panel-page-sub">Desktop pet client for lucky backend</span>
          </div>
        </header>

        <div className={m('about-section')}>
          <div className="skills-zone-head">
            <span className="skills-zone-eyebrow">VERSION</span>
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
              label="平台"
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
            <span className="skills-zone-eyebrow">RUNTIME</span>
          </div>
          <div className="ui-group">
            <DataRow label="后端地址" value={s?.apiBaseUrl ?? '—'} />
            <DataRow label="当前 session" value={s?.sessionId ?? '—'} />
            <DataRow label="当前 persona" value={p ? `${p.name} (${p.id})` : '—'} />
            <DataRow
              label="活跃音色"
              value={
                activePreset
                  ? `${activePreset.name} (${activePreset.voice || getVoiceId(activePreset.body) || '未指定 voice_id'})`
                  : '—'
              }
            />
          </div>
        </div>

        <div className={m('about-section')}>
          <div className="skills-zone-head">
            <span className="skills-zone-eyebrow">HOTKEYS</span>
          </div>
          <div className="ui-group">
            <DataRow label="双击角色" value="打开 / 关闭输入框" />
            <DataRow label="Esc" value="关闭窗口 / 关闭输入" />
            <DataRow label="Enter" value="发送消息" />
            <DataRow label="Shift + Enter" value="输入框换行" />
            <DataRow label="右键" value="打开动作面板" />
          </div>
        </div>

        <div className={m('about-section')}>
          <div className="skills-zone-head">
            <span className="skills-zone-eyebrow is-danger">DANGER ZONE</span>
          </div>
          <div className="ui-group">
            <DataRow
              label="重置所有设置"
              hint="删除 ~/.lucky/live2d-config.json，下次启动恢复 Zod 默认值"
              trailing={
                <Button variant="danger" onClick={() => { setConfirmOpen(true) }}>
                  <Icon name="reset" size={14} /> 重置
                </Button>
              }
            />
          </div>
        </div>
      </section>

      <Modal
        open={confirmOpen}
        title="重置所有设置？"
        confirmLabel="重置"
        confirmVariant="danger"
        onConfirm={() => void doReset()}
        onClose={() => { setConfirmOpen(false) }}
      >
        <p>
          这会覆盖 <code>~/.lucky/live2d-config.json</code> 的所有字段，下次启动恢复 Zod 默认值。
        </p>
        <p>当前 persona 和对话历史不受影响。</p>
      </Modal>
    </>
  )
}
