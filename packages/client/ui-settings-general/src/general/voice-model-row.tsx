// Voice-model row — a plain DataRow child of a `.ui-group`, exactly like
// the TTS panel lists (TTS 预设 / TTS Engines). No wrapper div, no per-row
// CSS: the shared `.ui-group > .ui-data-row` styles (hairline dividers,
// hover, active accent) apply automatically. The 默认 badge + progress bar
// are the only model-specific bits.
//
// VoiceModelList owns the cached rows + download state so `voice:status`
// progress ticks re-render only this subtree — the home page used to rebuild
// the whole panel on every tick.
import { useCallback, useEffect, useState } from 'react'
import { DataRow, Button, Skeleton } from '@lucky/ui-primitives'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Icon } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-general/general-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const sc = makeScoped(css)

export interface VoiceModel {
  id: string
  label: string
  displayLabel: string
  sizeBytes: number
  downloaded: boolean
  default?: boolean
}

interface VoiceModelRowProps {
  model: VoiceModel
  isActive: boolean
  isDownloading: boolean
  phase: string | null
  progress: number | null
  onSwitch: () => void | Promise<void>
  onRemove: () => void | Promise<void>
  onPause: () => void
  onCancel: () => void | Promise<void>
  onResume: () => void | Promise<void>
  onDownload: () => void | Promise<void>
}

export function VoiceModelRow({
  model,
  isActive,
  isDownloading,
  phase,
  progress,
  onSwitch,
  onRemove,
  onPause,
  onCancel,
  onResume,
  onDownload,
}: VoiceModelRowProps): React.JSX.Element {
  const t = useT(NS)
  const isPaused = !isDownloading && progress !== null && progress < 1
  const sizeMb = Math.round(model.sizeBytes / 1_000_000)
  const pct = Math.round((progress ?? 0) * 100)
  const phaseText = phase === 'loading' ? t('voiceModels.phaseLoading') : t('voiceModels.phaseDownloading')

  // Trailing icon-only buttons — same pattern as TTS panel rows.
  const trailing = (
    <>
      {model.downloaded && !isActive ? (
        <Button
          variant="ghost"
          iconOnly
          aria-label={t('voiceModels.setDefault')}
          title={t('voiceModels.setDefaultTitle', { label: model.label })}
          onClick={(ev) => {
            ev.stopPropagation()
            void onSwitch()
          }}
        >
          <Icon name="arrow-up-right" size={14} />
        </Button>
      ) : null}
      {!model.downloaded && !isDownloading && !isPaused ? (
        <Button
          variant="ghost"
          iconOnly
          aria-label={t('voiceModels.download')}
          title={t('voiceModels.downloadTitle')}
          onClick={(ev) => {
            ev.stopPropagation()
            void onDownload()
          }}
        >
          <Icon name="download" size={14} />
        </Button>
      ) : null}
      {isDownloading ? (
        <>
          <Button
            variant="ghost"
            iconOnly
            aria-label={t('voiceModels.pause')}
            title={t('voiceModels.pause')}
            onClick={(ev) => {
              ev.stopPropagation()
              onPause()
            }}
          >
            <Icon name="stop" size={14} />
          </Button>
          <Button
            variant="ghost"
            iconOnly
            aria-label={t('voiceModels.cancel')}
            title={t('voiceModels.cancel')}
            onClick={(ev) => {
              ev.stopPropagation()
              void onCancel()
            }}
          >
            <Icon name="close" size={14} />
          </Button>
        </>
      ) : null}
      {isPaused ? (
        <>
          <Button
            variant="ghost"
            iconOnly
            aria-label={t('voiceModels.resume')}
            title={t('voiceModels.resumeTitle')}
            onClick={(ev) => {
              ev.stopPropagation()
              void onResume()
            }}
          >
            <Icon name="play" size={14} />
          </Button>
          <Button
            variant="ghost"
            iconOnly
            aria-label={t('voiceModels.cancel')}
            title={t('voiceModels.cancel')}
            onClick={(ev) => {
              ev.stopPropagation()
              void onCancel()
            }}
          >
            <Icon name="close" size={14} />
          </Button>
        </>
      ) : null}
      {model.downloaded && !isDownloading ? (
        <Button
          variant="ghost"
          iconOnly
          className="list-del"
          aria-label={t('voiceModels.delete')}
          title={t('voiceModels.delete')}
          onClick={(ev) => {
            ev.stopPropagation()
            void onRemove()
          }}
        >
          <Icon name="trash" size={14} />
        </Button>
      ) : null}
    </>
  )

  const statusText = isDownloading
    ? t('voiceModels.statusProgress', { phase: phaseText, pct })
    : isPaused
      ? t('voiceModels.statusPaused', { pct })
      : `${sizeMb} MB`

  return (
    <DataRow
      label={
        <>
          <strong>{model.displayLabel}</strong>
          <DataRow.Secondary>· {model.label}</DataRow.Secondary>
          <DataRow.Secondary> · {statusText}</DataRow.Secondary>
        </>
      }
      trailing={
        <>
          {isActive ? <Tag tone="success">{t('voiceModels.defaultBadge')}</Tag> : null}
          {trailing}
        </>
      }
      active={false}
      onClick={model.downloaded && !isActive && !isDownloading ? () => void onSwitch() : undefined}
      hint={
        isDownloading ? (
          <div
            className={sc('voice-model-progress')}
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={{ width: `${pct}%` }} />
          </div>
        ) : null
      }
    />
  )
}

/** Offline-model list — caches the rows and per-row download state, re-fetched
 *  on mount and after each download/remove so the UI reflects what's on disk
 *  rather than guessing from the lang dropdown alone. */
export function VoiceModelList({
  activeId,
  onActivate,
  onToast,
}: {
  activeId: string
  onActivate: (id: string) => void
  onToast: (msg: string) => void
}): React.JSX.Element {
  const t = useT(NS)
  // null = the model catalog hasn't been read yet; the list below renders
  // shaped placeholders until it lands.
  const [models, setModels] = useState<VoiceModel[] | null>(null)
  const loadingModels = models === null
  const [downloading, setDownloading] = useState<Record<string, boolean>>({})
  // Per-row download progress (0..1) — pulled from main's `voice:status`
  // stream which carries the lang + size label so the matching row gets
  // the bar. Cleared once the row transitions to "downloaded" so the
  // bar disappears on success.
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({})
  const [downloadPhase, setDownloadPhase] = useState<Record<string, string>>({})

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const rows = (await shell?.voice.models.list()) ?? []
      setModels(Array.isArray(rows) ? rows : [])
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void refresh()
    const offDone = onShellEvent('voice:download-done', () => {
      void refresh()
      setDownloadProgress({})
      setDownloadPhase({})
      setDownloading({})
    })
    const offStatus = onShellEvent('voice:status', (raw) => {
      const p = raw as { phase?: string; progress?: number; modelId?: string; message?: string } | null
      if (!p || !p.modelId) return
      const key = p.modelId
      if (p.phase === 'downloading' && typeof p.progress === 'number') {
        const progress = p.progress
        setDownloadProgress(m => ({ ...m, [key]: progress }))
        setDownloadPhase(m => ({ ...m, [key]: 'downloading' }))
      } else if (p.phase === 'loading') {
        setDownloadPhase(m => ({ ...m, [key]: 'loading' }))
      } else if (p.phase === 'error') {
        setDownloading((m) => {
          const n = { ...m }
          Reflect.deleteProperty(n, key)
          return n
        })
        setDownloadProgress((m) => {
          const n = { ...m }
          Reflect.deleteProperty(n, key)
          return n
        })
      }
    })
    return () => {
      offDone()
      offStatus()
    }
  }, [refresh])

  const handleRemove = useCallback(
    async (id: string): Promise<void> => {
      await shell?.voice.models.remove(id)
      await refresh()
    },
    [refresh],
  )
  const handlePause = useCallback((id: string): void => {
    void shell?.voice.models.pause(id)
    // Pause is not an error — downloadVoiceModel returns normally. Clear
    // downloading so the row flips to the paused state (resume + cancel).
    setDownloading((d) => {
      const n = { ...d }
      Reflect.deleteProperty(n, id)
      return n
    })
  }, [])
  const handleCancel = useCallback(async (id: string): Promise<void> => {
    await shell?.voice.models.cancel(id)
    setDownloading((d) => {
      const n = { ...d }
      Reflect.deleteProperty(n, id)
      return n
    })
    setDownloadProgress((p) => {
      const n = { ...p }
      Reflect.deleteProperty(n, id)
      return n
    })
    setDownloadPhase((p) => {
      const n = { ...p }
      Reflect.deleteProperty(n, id)
      return n
    })
  }, [])
  const handleResume = useCallback(async (id: string): Promise<void> => {
    setDownloading(d => ({ ...d, [id]: true }))
    try {
      await shell?.voice.models.resume(id)
    } catch {
      setDownloading((d) => {
        const n = { ...d }
        Reflect.deleteProperty(n, id)
        return n
      })
    }
  }, [])
  const handleDownload = useCallback(
    async (id: string): Promise<void> => {
      setDownloading(d => ({ ...d, [id]: true }))
      setDownloadProgress(p => ({ ...p, [id]: 0 }))
      try {
        await shell?.voice.models.download(id)
      } catch (e) {
        // The rejected promise carries main's friendly message — surface it
        // instead of silently dropping the failure.
        const msg = localizedError(e)
        onToast(msg)
        setDownloading((d) => {
          const n = { ...d }
          Reflect.deleteProperty(n, id)
          return n
        })
        setDownloadProgress((p) => {
          const n = { ...p }
          Reflect.deleteProperty(n, id)
          return n
        })
        setDownloadPhase((p) => {
          const n = { ...p }
          Reflect.deleteProperty(n, id)
          return n
        })
      }
    },
    [onToast],
  )

  return (
    <div className={sc('voice-models')}>
      <div className={sc('voice-models-head')}>
        <span className={sc('voice-models-title')}>{t('voiceModels.title')}</span>
        <span className={sc('voice-models-hint')}>
          {t('voiceModels.hint')}
        </span>
      </div>
      {/* Same component as the TTS panel lists: plain ui-group with DataRow
          direct children (no wrapper divs). */}
      <div
        className="ui-group"
        role={loadingModels ? 'status' : undefined}
        aria-label={loadingModels ? t('voiceModels.loadingAria') : undefined}
      >
        {loadingModels
          ? [0, 1].map(i => (
            <div key={i} className="ui-data-row" aria-hidden>
              <div className="ui-data-row-main">
                <Skeleton height={14} width="38%" delay={i * 60} />
                <Skeleton height={12} width="22%" delay={i * 60 + 40} style={{ marginLeft: 'auto' }} />
                {/* Stand-in for the trailing controls — a real row's line is
                      as tall as those, so without it the placeholder lands short. */}
                <Skeleton height={28} width={28} delay={i * 60 + 80} />
              </div>
            </div>
          ))
          : models.map(m => (
            <VoiceModelRow
              key={m.id}
              model={m}
              isActive={activeId ? activeId === m.id : m.default === true}
              onSwitch={() => { onActivate(m.id) }}
              isDownloading={downloading[m.id]}
              phase={downloadPhase[m.id] ?? null}
              progress={downloadProgress[m.id] ?? null}
              onRemove={() => void handleRemove(m.id)}
              onPause={() => { handlePause(m.id) }}
              onCancel={() => void handleCancel(m.id)}
              onResume={() => void handleResume(m.id)}
              onDownload={() => void handleDownload(m.id)}
            />
          ))}
      </div>
    </div>
  )
}
