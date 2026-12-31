// Numbered field row: rail/index + label + status pill + control.
// The provider add/edit modal composes its form from these strips.
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

interface ChannelStripProps {
  index: string
  label: string
  hint?: string
  status: 'empty' | 'ok' | 'err'
  children: React.ReactNode
}

export function ChannelStrip({ index, label, hint, status, children }: ChannelStripProps): React.JSX.Element {
  const t = useT(NS)
  return (
    <div className={`tce-strip is-${status}`}>
      <div className="tce-strip-rail" aria-hidden>
        <span className="tce-strip-rail-index">{index}</span>
      </div>
      <div className="tce-strip-body">
        <div className="tce-strip-head">
          <span className="tce-strip-label">{label}</span>
          <span className={`tce-strip-pill is-${status}`}>
            <span className="tce-strip-pill-dot" aria-hidden />
            {status === 'ok' ? t('channel.ready') : status === 'err' ? t('channel.invalid') : t('channel.pending')}
          </span>
        </div>
        <div className="tce-strip-control">{children}</div>
        {hint ? <p className="tce-strip-hint">{hint}</p> : null}
      </div>
    </div>
  )
}
