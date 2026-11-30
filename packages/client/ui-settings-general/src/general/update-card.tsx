// Desktop updates — dsh's explicit check → download → install lifecycle.
// Automatic checks only discover a version; the two transfers are buttons.

import { useEffect, useState } from 'react'
import { Button, Dropdown } from '@lucky/ui-primitives'
import type { DesktopUpdateChannel, DesktopUpdateState } from '@lucky/contracts/update.js'
import { shell } from '@lucky/client-runtime/host.js'
import { GroupCard, GroupRow } from './layout'

function statusText(state: DesktopUpdateState | null): string {
  if (state === null) return '读取中…'
  switch (state.phase) {
    case 'checking': return '检查中…'
    case 'available': return `有新版本 v${state.version ?? ''}`
    case 'downloading': return `下载中 ${Math.round(state.percent ?? 0)}%`
    case 'verifying': return '校验中…'
    case 'ready': return `已下载 v${state.version ?? ''}`
    case 'installing': return '正在安装…'
    case 'error': return state.failedOperation === 'check' ? '检查失败'
      : state.failedOperation === 'download' ? '下载失败' : '安装失败'
    default: return '已是最新'
  }
}

export function DesktopUpdateCard(): React.JSX.Element | null {
  const updates = shell?.updates
  const [state, setState] = useState<DesktopUpdateState | null>(null)
  const [channel, setChannel] = useState<DesktopUpdateChannel>('nightly')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (updates === undefined) return undefined
    let alive = true
    void updates.status().then((next) => { if (alive) setState(next) }).catch(() => undefined)
    void updates.channel.get().then((next) => { if (alive) setChannel(next) }).catch(() => undefined)
    const off = updates.onState((next) => { setState(next) })
    return () => {
      alive = false
      off()
    }
  }, [updates])

  if (updates === undefined || state === null || state.available === false) return null

  const run = (action: () => Promise<DesktopUpdateState>): void => {
    setBusy(true)
    void action().then(setState).catch((error: unknown) => {
      setState({ phase: 'error', channel, available: true, message: error instanceof Error ? error.message : String(error) })
    }).finally(() => { setBusy(false) })
  }

  const active = state.phase === 'checking' || state.phase === 'downloading'
    || state.phase === 'verifying' || state.phase === 'installing'
  const version = state.version

  return (
    <GroupCard icon="refresh" title="更新" hint="自动检查只发现版本；下载与安装由你确认。">
      <GroupRow
        label="更新通道"
        hint="nightly 包含预发布版本，stable 只跟随稳定版。"
        status={channel === 'stable' ? '稳定版' : '每夜版'}
        statusTone="live"
      >
        <Dropdown
          block
          value={channel}
          onChange={(value) => {
            const next: DesktopUpdateChannel = value === 'stable' ? 'stable' : 'nightly'
            setChannel(next)
            run(() => updates.channel.set(next))
          }}
          items={[
            { value: 'nightly', label: 'nightly' },
            { value: 'stable', label: 'stable' },
          ]}
        />
      </GroupRow>
      <GroupRow
        label="状态"
        hint={state.message ?? '检查、下载并安装桌面更新。'}
        status={statusText(state)}
        statusTone={state.phase === 'error' ? 'muted' : 'live'}
      >
        {state.phase === 'available' && version !== undefined ? (
          <Button variant="primary" disabled={busy} onClick={() => { run(() => updates.download(version)) }}>
            下载
          </Button>
        ) : null}
        {state.phase === 'ready' && version !== undefined ? (
          <Button variant="primary" disabled={busy} onClick={() => { run(() => updates.install(version)) }}>
            安装并重启
          </Button>
        ) : null}
        <Button disabled={busy || active} onClick={() => { run(() => updates.check()) }}>
          {state.phase === 'error' ? '重试' : '检查更新'}
        </Button>
      </GroupRow>
    </GroupCard>
  )
}
