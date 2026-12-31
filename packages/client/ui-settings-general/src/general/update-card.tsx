// Desktop updates — dsh's explicit check → download → install lifecycle.
// Automatic checks only discover a version; the two transfers are buttons.

import { useEffect, useRef, useState } from 'react'
import { useT, type Translate } from '@lucky/client-runtime/i18n.js'
import { Button, Dropdown } from '@lucky/ui-primitives'
import type { DesktopAgentUpdateState, DesktopUpdateChannel, DesktopUpdateState } from '@lucky/contracts/update.js'
import { shell } from '@lucky/client-runtime/host.js'
import { NS } from './update-card-locales.js'
import { GroupCard, GroupRow } from './layout'

function statusText(state: DesktopUpdateState | null, t: Translate): string {
  if (state === null) return t('read')
  switch (state.phase) {
    case 'checking': return t('checking')
    case 'available': return t('available', { version: state.version ?? '' })
    case 'downloading': return t('downloading', { percent: Math.round(state.percent ?? 0) })
    case 'verifying': return t('verifying')
    case 'ready': return t('ready', { version: state.version ?? '' })
    case 'installing': return t('installing')
    case 'error': return state.failedOperation === 'check' ? t('errorCheck')
      : state.failedOperation === 'download' ? t('errorDownload') : t('errorInstall')
    default: return t('upToDate')
  }
}

function agentStatusText(agent: DesktopAgentUpdateState, t: Translate): string {
  switch (agent.phase) {
    case 'checking': return t('checking')
    case 'available': return t('agent.available', { available: agent.availableVersion ?? '', current: agent.version ?? '' })
    case 'downloading': return t('agent.downloading', {
      version: agent.availableVersion ?? '',
      percent: agent.percent === undefined ? '' : ` ${Math.round(agent.percent)}%`,
    })
    case 'ready': return t('agent.ready', { version: agent.availableVersion ?? '' })
    case 'installing': return t('agent.installing')
    case 'error': return agent.message ?? t('agent.error')
    default: return agent.version === undefined ? '—' : t('agent.latest', { version: agent.version })
  }
}

export function DesktopUpdateCard(): React.JSX.Element | null {
  const t = useT(NS)
  const updates = shell?.updates
  const [state, setState] = useState<DesktopUpdateState | null>(null)
  const [channel, setChannel] = useState<DesktopUpdateChannel>('nightly')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const running = useRef(false)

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

  if (updates === undefined || state === null || (state.available === false && state.agent?.id === undefined)) return null

  // The main process broadcasts every transition on `update:state`; an action's
  // IPC reply is ignored here so a late reply cannot overwrite a newer push.
  const run = (action: () => Promise<DesktopUpdateState>): void => {
    if (running.current) return
    running.current = true
    setBusy(true)
    setActionError(undefined)
    void action().catch((error: unknown) => {
      setActionError(error instanceof Error ? error.message : String(error))
    }).finally(() => {
      running.current = false
      setBusy(false)
    })
  }

  const agent = state.agent
  const stateActive = state.phase === 'checking' || state.phase === 'downloading'
    || state.phase === 'verifying' || state.phase === 'installing'
  const agentActive = agent?.phase === 'checking' || agent?.phase === 'downloading' || agent?.phase === 'installing'
  const active = stateActive || agentActive
  const locked = active || state.phase === 'ready' || agent?.phase === 'ready'
  const version = state.version
  const retryOperation = state.phase === 'error' && version !== undefined
    ? state.failedOperation === 'download'
      ? 'download' as const
      : state.failedOperation === 'install' ? 'install' as const : undefined
    : undefined

  return (
    <GroupCard icon="refresh" title={t('title')} hint={t('card.hint')}>
      <GroupRow
        label={t('channel.label')}
        hint={t('channel.hint')}
        status={channel === 'stable' ? t('channel.stable') : t('channel.nightly')}
        statusTone="live"
      >
        <Dropdown
          block
          value={channel}
          disabled={busy || locked}
          onValueChange={(value) => {
            if (busy || locked) return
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
      {agent === undefined || (agent.id === undefined && agent.version === undefined) ? null : (
        <GroupRow
          label={t('agent.label')}
          hint={agent.message ?? (agent.id === undefined ? t('agent.currentHint') : t('agent.versionHint', { id: agent.id }))}
          status={agentStatusText(agent, t)}
          statusTone={agent.phase === 'error' ? 'muted' : 'live'}
          statusLoading={agentActive}
        >
          {null}
        </GroupRow>
      )}
      <GroupRow
        label={t('status.label')}
        hint={actionError ?? state.message ?? t('status.hint')}
        status={statusText(state, t)}
        statusTone={state.phase === 'error' ? 'muted' : 'live'}
        statusLoading={stateActive}
      >
        {state.phase === 'available' && version !== undefined ? (
          <Button variant="primary" disabled={busy} onClick={() => { run(() => updates.download(version)) }}>
            {t('action.download')}
          </Button>
        ) : null}
        {state.phase === 'ready' && version !== undefined ? (
          <Button variant="primary" disabled={busy} onClick={() => { run(() => updates.install(version)) }}>
            {t('action.installRestart')}
          </Button>
        ) : null}
        {retryOperation !== undefined && version !== undefined ? (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              run(() => retryOperation === 'download' ? updates.download(version) : updates.install(version))
            }}
          >
            {t('action.retry')}
          </Button>
        ) : null}
        {retryOperation === undefined && ((state.phase !== 'available' && state.phase !== 'ready') || version === undefined) ? (
          <Button disabled={busy || active} onClick={() => { run(() => updates.check()) }}>
            {state.phase === 'error' ? t('action.retry') : t('action.check')}
          </Button>
        ) : null}
      </GroupRow>
    </GroupCard>
  )
}
