// InfoCard — title + body prose. Reads as a quote box inside the
// chat thread; same `rounded-3xl` chrome as the user message bubble
// so it sits visually inside the conversation stream.

import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from '@lucky/chat/locales.js'
import type { GuInfoProps } from '@lucky/chat/generative-ui/types.js'

export function InfoCard({ props }: { props: GuInfoProps }): React.JSX.Element {
  const t = useT(NS)
  return (
    <div className="gu-info-card" role="figure" aria-label={props.title ?? t('gu.infoCardAria')}>
      {props.title ? <div className="gu-info-title">{props.title}</div> : null}
      {props.body ? <div className="gu-info-body">{props.body}</div> : null}
      <button
        type="button"
        className="gu-info-ack"
        onClick={() => { bus.emit('gu:action', { id: 'info.ack', label: t('gu.ok'), payload: props }) }}
      >
        {t('gu.ok')}
      </button>
    </div>
  )
}
