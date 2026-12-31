// Numbered field row: rail/index + label + status pill + control.
// The provider add/edit modal composes its form from these strips.
import { StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

interface ChannelStripProps {
  index: string
  label: string
  hint?: string
  status: 'empty' | 'ok' | 'err'
  children: React.ReactNode
}

/** The ready / invalid / pending verdict of one strip, on dsh's Tag + StateDot. */
export function StripStatusPill({ status }: { status: ChannelStripProps['status'] }): React.JSX.Element {
  const t = useT(NS)
  return (
    <Tag tone={status === 'ok' ? 'success' : status === 'err' ? 'danger' : 'neutral'} className="tce-strip-pill">
      <StateDot state={status === 'ok' ? 'done' : status === 'err' ? 'error' : 'idle'} />
      {status === 'ok' ? t('channel.ready') : status === 'err' ? t('channel.invalid') : t('channel.pending')}
    </Tag>
  )
}

export function ChannelStrip({ index, label, hint, status, children }: ChannelStripProps): React.JSX.Element {
  return (
    <div className={`tce-strip is-${status}`}>
      <div className="tce-strip-rail" aria-hidden>
        <span className="tce-strip-rail-index">{index}</span>
      </div>
      <div className="tce-strip-body">
        <div className="tce-strip-head">
          <span className="tce-strip-label">{label}</span>
          <StripStatusPill status={status} />
        </div>
        <div className="tce-strip-control">{children}</div>
        {hint ? <p className="tce-strip-hint">{hint}</p> : null}
      </div>
    </div>
  )
}
