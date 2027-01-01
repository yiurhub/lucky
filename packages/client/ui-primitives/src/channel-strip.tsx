// Numbered field row: rail/index + label + status badge + control.
// The provider add/edit modal composes its form from these strips.
import { useT } from '@lucky/client-runtime/i18n.js'
import { Badge } from './badge'
import { NS } from './locales.js'

export type ChannelStripStatus = 'empty' | 'ok' | 'err'

/** The strip-head status badge — shared by ChannelStrip and the provider
 *  modal's models strip so both read the same. */
export function ChannelStatusTag({ status }: { status: ChannelStripStatus }): React.JSX.Element {
  const t = useT(NS)
  return (
    <Badge variant={status === 'ok' ? 'accent' : status === 'err' ? 'error' : 'neutral'} dot>
      {status === 'ok' ? t('channel.ready') : status === 'err' ? t('channel.invalid') : t('channel.pending')}
    </Badge>
  )
}

interface ChannelStripProps {
  index: string
  label: string
  hint?: string
  status: ChannelStripStatus
  children: React.ReactNode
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
          <ChannelStatusTag status={status} />
        </div>
        <div className="tce-strip-control">{children}</div>
        {hint ? <p className="tce-strip-hint">{hint}</p> : null}
      </div>
    </div>
  )
}
